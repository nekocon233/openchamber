import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChatSurfaceMode } from './chatSurfaceContextValue';

const dom = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: dom, document: dom.document, navigator: dom.navigator, localStorage: dom.localStorage,
  Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node, Event: dom.Event, MouseEvent: dom.MouseEvent,
  CustomEvent: dom.CustomEvent, MutationObserver: dom.MutationObserver,
  IS_REACT_ACT_ENVIRONMENT: true,
});
// Store bootstrap is unrelated to the click; pending transport keeps it out of this fixture.
globalThis.fetch = Object.assign(() => new Promise<Response>(() => {}), globalThis.fetch);

const { useOpenChatLink } = await import('./useOpenChatLink');
const { ChatSurfaceContext } = await import('./chatSurfaceContextValue');
const { I18nProvider } = await import('@/lib/i18n');
const { useUIStore } = await import('@/stores/useUIStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { usePullRequestSelectionStore, pullRequestNavigationKey } = await import('@/stores/usePullRequestSelectionStore');
const { getRuntimeKey } = await import('@/lib/runtime-switch');
const { useGuestsStore } = await import('@/lib/guests/store');
const { useGuestItemStore } = await import('@/lib/guests/item-store');
const { connectMobileWorkspaceOpener } = await import('@/lib/mobileWorkspaceTabs');
const { DESKTOP_GUEST_ID, DESKTOP_PANEL_MODE, getEditorDesktopTabState } = await import('@/lib/workspace/editorTabs');
const { useOpenOnBoard } = await import('@/components/sourceBoard/openOnBoard');
const { useWorkStatusNavigation } = await import('./work-status/useWorkStatusNavigation');
const { useSourceBoardStore } = await import('@/stores/useSourceBoardStore');
const { useLinearAuthStore } = await import('@/stores/useLinearAuthStore');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { createWebAPIs } = await import('../../../../web/src/api/index');
const apis = createWebAPIs();

const external: string[] = [];
Object.defineProperty(dom, 'open', { value: (url: string) => { external.push(url); return dom; } });
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  external.length = 0;
  Object.defineProperty(dom, '__OPENCHAMBER_ELECTRON__', { configurable: true, value: { runtime: 'electron' } });
  Reflect.deleteProperty(dom, '__VSCODE_CONFIG__');
  useUIStore.setState({ isMobile: false, openTrackerLinksOnBoard: true, openLinksInBrowserPanel: false, isSourceBoardOpen: false, contextPanelByDirectory: {}, workspaceLayout: 'classic', contextSurfaceZones: {} });
  useDirectoryStore.setState({ currentDirectory: '/repo' });
  useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null, newSessionDraft: { ...useSessionUIStore.getInitialState().newSessionDraft } });
  useProjectsStore.setState({ projects: [{ id: 'p1', path: '/repo', addedAt: 1 }], activeProjectId: 'p1' });
  usePullRequestSelectionStore.getState().resetOpenRequests();
  useSourceBoardStore.setState({ choices: {}, repositoryFocus: null, linearFocus: null });
  useLinearAuthStore.setState({ status: { connected: true } });
  useGuestsStore.getState().resetForRuntimeSwitch(getRuntimeKey());
  useGuestItemStore.setState({ pendingItemByGuest: {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function clickLink(url: string, directory = '/repo', surface: ChatSurfaceMode = 'default', entry: 'chat' | 'badge' | 'status' | 'status-without-url' = 'chat', modifiers: Pick<MouseEventInit, 'ctrlKey' | 'metaKey'> = {}) {
  function Probe() {
    const open = useOpenChatLink(directory);
    const openBadge = useOpenOnBoard();
    const status = useWorkStatusNavigation(directory);
    return <button onClick={(event) => {
      if (entry === 'badge') openBadge(url, directory, event);
      else if (entry === 'status' || entry === 'status-without-url') status.openChangeRequest({ provider: 'github', number: 12, repo: { owner: 'org', repo: 'repo' }, url: entry === 'status-without-url' ? null : url });
      else open(url);
    }}>Open</button>;
  }
  await act(async () => root.render(
    <I18nProvider><RuntimeAPIContext.Provider value={apis}>
      <ChatSurfaceContext.Provider value={surface}><Probe /></ChatSurfaceContext.Provider>
    </RuntimeAPIContext.Provider></I18nProvider>,
  ));
  await act(async () => host.querySelector('button')?.dispatchEvent(new MouseEvent('click', { bubbles: true, ...modifiers })));
}

describe('chat tracker link destinations', () => {
  const urls = [
    'https://github.com/org/repo/pull/12',
    'https://github.com/org/repo/issues/13',
    'https://gitlab.com/group/repo/-/merge_requests/14',
    'https://linear.app/workspace/issue/PROJ-15/example',
  ];
  for (const openLinksInBrowserPanel of [false, true]) {
    test(`external tracker links skip both internal destinations with browser preference ${openLinksInBrowserPanel}`, async () => {
      useUIStore.setState({ openTrackerLinksOnBoard: false, openLinksInBrowserPanel });
      for (const url of urls) await clickLink(url);
      expect(external).toEqual(urls);
      expect(useUIStore.getState().isSourceBoardOpen).toBe(false);
      expect(useUIStore.getState().contextPanelByDirectory).toEqual({});
      expect(useSourceBoardStore.getState().repositoryFocus).toBeNull();
      expect(useSourceBoardStore.getState().linearFocus).toBeNull();
    });

    test(`internal tracker links request manual failure handling with browser preference ${openLinksInBrowserPanel}`, async () => {
      useUIStore.setState({ openTrackerLinksOnBoard: true, openLinksInBrowserPanel });
      await clickLink(urls[0]);
      expect(useUIStore.getState().isSourceBoardOpen).toBe(false);
      expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs).toMatchObject([{ mode: 'pr' }]);
      expect(usePullRequestSelectionStore.getState().openRequests.get(pullRequestNavigationKey(getRuntimeKey(), '/repo'))).toMatchObject({ sourceDirectory: '/repo', url: urls[0], failureBehavior: 'manual' });
      for (const url of urls.slice(1)) await clickLink(url);
      expect(external).toEqual([]);
      expect(useUIStore.getState().isSourceBoardOpen).toBe(true);
      expect(useSourceBoardStore.getState().repositoryFocus).toMatchObject({ projectId: 'p1', failureBehavior: 'manual', query: urls[2] });
      expect(useSourceBoardStore.getState().linearFocus).toMatchObject({ identifier: 'PROJ-15', url: urls[3], failureBehavior: 'manual' });
    });
  }

  test('badges and work status focus an existing PR pane without toggling it or the conversation', async () => {
    useUIStore.setState({ workspaceLayout: 'editor', contextSurfaceZones: { pr: 'bottom' }, isSourceBoardOpen: true });
    const session = useSessionUIStore.getState();
    const project = useProjectsStore.getState().activeProjectId;
    await clickLink(urls[0], '/repo', 'default', 'badge');
    const first = usePullRequestSelectionStore.getState().openRequests.get(pullRequestNavigationKey(getRuntimeKey(), '/repo'));
    await clickLink(urls[0], '/repo', 'default', 'status');
    const panel = useUIStore.getState().contextPanelByDirectory['/repo'];
    expect(panel?.tabs.filter(tab => tab.mode === 'pr')).toHaveLength(1);
    expect(panel?.zones?.bottom?.isOpen).toBe(true);
    expect(useUIStore.getState().isSourceBoardOpen).toBe(false);
    expect(usePullRequestSelectionStore.getState().openRequests.get(pullRequestNavigationKey(getRuntimeKey(), '/repo'))).not.toBe(first);
    expect(useSessionUIStore.getState()).toBe(session);
    expect(useProjectsStore.getState().activeProjectId).toBe(project);
    expect(external).toEqual([]);
  });

  test('another project supplies the PR authority while the current workspace hosts its window', async () => {
    useProjectsStore.setState({ projects: [{ id: 'p1', path: '/repo', addedAt: 1 }, { id: 'p2', path: '/other', addedAt: 2 }] });
    await clickLink(urls[0], '/other', 'default', 'badge');
    expect(usePullRequestSelectionStore.getState().openRequests.get(pullRequestNavigationKey(getRuntimeKey(), '/repo'))).toMatchObject({ workspaceDirectory: '/repo', sourceDirectory: '/other' });
    expect(useUIStore.getState().contextPanelByDirectory['/other']).toBeUndefined();
    expect(useDirectoryStore.getState().currentDirectory).toBe('/repo');
    expect(useProjectsStore.getState().activeProjectId).toBe('p1');
  });

  test('a work-status row without a URL still names the PR by its authoritative repository and number', async () => {
    await clickLink(urls[0], '/repo', 'default', 'status-without-url');
    expect(usePullRequestSelectionStore.getState().openRequests.get(pullRequestNavigationKey(getRuntimeKey(), '/repo'))).toMatchObject({ url: urls[0], sourceDirectory: '/repo' });
    expect(useUIStore.getState().isSourceBoardOpen).toBe(false);
  });

  test('modifier clicks on badges stay external and hosted mobile keeps the board', async () => {
    await clickLink(urls[0], '/repo', 'default', 'badge', { ctrlKey: true });
    expect(external).toEqual([urls[0]]);
    expect(usePullRequestSelectionStore.getState().openRequests.size).toBe(0);
    useUIStore.setState({ isMobile: true });
    await clickLink(urls[0]);
    expect(useUIStore.getState().isSourceBoardOpen).toBe(true);
    expect(useUIStore.getState().contextPanelByDirectory).toEqual({});
    expect(usePullRequestSelectionStore.getState().openRequests.size).toBe(0);
  });

  test('an unavailable project reports the problem without automatically opening a browser', async () => {
    useUIStore.setState({ openLinksInBrowserPanel: true });
    await clickLink(urls[0], '/not-an-open-project');
    expect(external).toEqual([]);
    expect(useUIStore.getState().isSourceBoardOpen).toBe(false);
    expect(useUIStore.getState().contextPanelByDirectory).toEqual({});
  });

  test('mini chat uses the external browser even with both internal preferences enabled', async () => {
    useUIStore.setState({ openLinksInBrowserPanel: true });
    await clickLink(urls[0], '/repo', 'mini-chat');
    expect(external).toEqual([urls[0]]);
    expect(useUIStore.getState().isSourceBoardOpen).toBe(false);
  });

  test('VS Code keeps PR links external', async () => {
    Object.defineProperty(dom, '__VSCODE_CONFIG__', { configurable: true, value: { workspaceFolder: '/repo' } });
    await clickLink(urls[0]);
    await clickLink(urls[0], '/repo', 'default', 'badge');
    expect(external).toEqual([urls[0], urls[0]]);
    expect(usePullRequestSelectionStore.getState().openRequests.size).toBe(0);
    expect(useUIStore.getState().contextPanelByDirectory).toEqual({});
  });

  test('ordinary links retain the desktop browser preference', async () => {
    const url = 'https://example.com/help';
    useUIStore.setState({ openLinksInBrowserPanel: true });
    await clickLink(url);
    expect(external).toEqual([]);
    expect(useUIStore.getState().contextPanelByDirectory['/repo'].tabs[0]?.targetPath).toBe(url);
    useUIStore.setState({ openLinksInBrowserPanel: false });
    await clickLink(url);
    expect(external).toEqual([url]);
  });

  test('a workflow run link opens CI in the current workspace with the chat directory as its source', async () => {
    const url = 'https://GitHub.com/Org/Repo/actions/runs/46746686045/?check_suite_focus=true';
    useUIStore.setState({ openTrackerLinksOnBoard: false, openLinksInBrowserPanel: true });
    await clickLink(url, '/other');

    const request = usePullRequestSelectionStore.getState().ciOpenRequests.get(pullRequestNavigationKey(getRuntimeKey(), '/repo'));
    expect(request).toMatchObject({
      workspaceDirectory: '/repo', sourceDirectory: '/other', runId: '46746686045',
      link: { url, repositoryUrl: 'https://github.com/org/repo' },
    });
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs).toMatchObject([{ mode: 'ci' }]);
    expect(useDirectoryStore.getState().currentDirectory).toBe('/repo');
    expect(external).toEqual([]);
  });

  test('CI links open externally in mini chat and VS Code, and job and attempt links keep their destinations', async () => {
    const url = 'https://github.com/org/repo/actions/runs/46746686045';
    const jobUrl = url + '/job/560';
    const attemptUrl = url + '/attempts/2';
    await clickLink(jobUrl);
    await clickLink(attemptUrl);
    await clickLink(url, '/repo', 'mini-chat');
    Object.defineProperty(dom, '__VSCODE_CONFIG__', { configurable: true, value: { workspaceFolder: '/repo' } });
    await clickLink(url);
    expect(external).toEqual([jobUrl, attemptUrl, url, url]);
    expect(usePullRequestSelectionStore.getState().ciOpenRequests.size).toBe(0);
    expect(useUIStore.getState().contextPanelByDirectory).toEqual({});
  });

  test('routes only localhost and 192.168.x.x links to Remote Desktop while keeping public, CI, and PR links out', async () => {
    const runtimeKey = getRuntimeKey();
    useGuestsStore.getState().replaceCatalog([{
      id: DESKTOP_GUEST_ID,
      name: 'Remote Desktop',
      icon: 'computer',
      entry: 'panel/index.html',
      pageEntry: 'panel/index.html',
      source: 'bundled',
      enabled: true,
      capabilities: { requested: [], granted: [] },
    }], runtimeKey);
    useUIStore.setState({ workspaceLayout: 'editor', openLinksInBrowserPanel: false });

    // Ordinary public and non-192.168 private links go to the browser.
    await clickLink('https://example.com/docs');
    await clickLink('http://10.0.0.5:3000/internal');
    expect(external).toEqual([
      'https://example.com/docs',
      'http://10.0.0.5:3000/internal',
    ]);
    expect(useUIStore.getState().contextPanelByDirectory['/repo']).toBeUndefined();
    expect(useGuestItemStore.getState().pendingItemByGuest[DESKTOP_GUEST_ID]).toBeUndefined();

    // localhost, loopback, and 192.168.x.x links route to the resident Remote Desktop tab without opening a side zone.
    external.length = 0;
    await clickLink('http://localhost:5173/app');
    expect(external).toEqual([]);
    const panel = useUIStore.getState().contextPanelByDirectory['/repo'];
    expect(getEditorDesktopTabState(panel, {}, 'left')).toBe('active');
    expect(panel?.zones.left.isOpen).toBe(false);
    expect(useGuestItemStore.getState().pendingItemByGuest[DESKTOP_GUEST_ID]?.item).toMatchObject({
      providerId: DESKTOP_GUEST_ID,
      url: 'http://localhost:5173/app',
    });

    await clickLink('http://127.0.0.1:4173/preview');
    expect(external).toEqual([]);
    expect(useGuestItemStore.getState().pendingItemByGuest[DESKTOP_GUEST_ID]?.item).toMatchObject({
      providerId: DESKTOP_GUEST_ID,
      url: 'http://127.0.0.1:4173/preview',
    });

    await clickLink('http://192.168.1.50:8080/dashboard');
    expect(external).toEqual([]);
    expect(useGuestItemStore.getState().pendingItemByGuest[DESKTOP_GUEST_ID]?.item).toMatchObject({
      providerId: DESKTOP_GUEST_ID,
      url: 'http://192.168.1.50:8080/dashboard',
    });

    // Public links still honor openLinksInBrowserPanel on desktop when enabled without overriding Remote Desktop pending items.
    useGuestItemStore.setState({ pendingItemByGuest: {} });
    useUIStore.setState({ openLinksInBrowserPanel: true });
    await clickLink('https://example.com/docs');
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some((tab) => tab.mode === 'browser' && tab.targetPath === 'https://example.com/docs')).toBe(true);
    await clickLink('https://github.com/org/repo/actions/runs/67890');
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some((tab) => tab.mode === 'ci')).toBe(true);
    expect(useGuestItemStore.getState().pendingItemByGuest[DESKTOP_GUEST_ID]).toBeUndefined();

    // GitHub PRs still open in the built-in PR pane.
    await clickLink('https://github.com/org/repo/pull/12');
    expect(usePullRequestSelectionStore.getState().openRequests.get(pullRequestNavigationKey(runtimeKey, '/repo'))).toMatchObject({
      url: 'https://github.com/org/repo/pull/12',
    });
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some((tab) => tab.mode === 'pr')).toBe(true);

    // Mini chat still opens local links externally.
    useGuestItemStore.setState({ pendingItemByGuest: {} });
    await clickLink('http://localhost:5173/mini', '/repo', 'mini-chat');
    expect(external).toEqual(['http://localhost:5173/mini']);
    expect(useGuestItemStore.getState().pendingItemByGuest[DESKTOP_GUEST_ID]).toBeUndefined();

    // Disabling Remote Desktop falls back to the existing link behavior.
    useGuestsStore.getState().replaceCatalog([{
      id: DESKTOP_GUEST_ID,
      name: 'Remote Desktop',
      icon: 'computer',
      entry: 'panel/index.html',
      source: 'bundled',
      enabled: false,
      capabilities: { requested: [], granted: [] },
    }], runtimeKey);
    await clickLink('http://192.168.1.50:8080/fallback');
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some((tab) => tab.mode === 'browser' && tab.targetPath === 'http://192.168.1.50:8080/fallback')).toBe(true);
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.filter((tab) => tab.mode === DESKTOP_PANEL_MODE)).toHaveLength(1);
  });

  test('routes hosted mobile loopback links to Remote Desktop and falls back when its workspace is unavailable', async () => {
    Reflect.deleteProperty(dom, '__OPENCHAMBER_ELECTRON__');
    Object.defineProperty(dom, '__OPENCHAMBER_SURFACE__', { configurable: true, value: 'mobile' });
    useUIStore.setState({ isMobile: true });
    useGuestsStore.getState().replaceCatalog([{
      id: DESKTOP_GUEST_ID,
      name: 'Remote Desktop',
      icon: 'computer',
      entry: 'panel/index.html',
      entryMobile: true,
      source: 'bundled',
      enabled: true,
      capabilities: { requested: [], granted: [] },
    }], getRuntimeKey(), [], 'linux');

    const openedTabs: string[] = [];
    const disconnect = connectMobileWorkspaceOpener(({ tab }) => { openedTabs.push(tab); });
    const local = 'http://localhost:5173/preview';
    const publicUrl = 'https://example.com/preview';
    const nativeUrl = 'http://localhost:5173/native';
    const unavailableUrl = 'http://127.0.0.1:5173/unavailable';
    try {
      await clickLink(publicUrl);
      await clickLink(local);
      expect(openedTabs).toEqual([DESKTOP_PANEL_MODE]);
      expect(external).toEqual([publicUrl]);
      expect(useUIStore.getState().contextPanelByDirectory).toEqual({});
      const pending = useGuestItemStore.getState().pendingItemByGuest[DESKTOP_GUEST_ID];
      expect(pending?.item).toMatchObject({ providerId: DESKTOP_GUEST_ID, url: local });

      Object.defineProperty(dom, 'Capacitor', { configurable: true, value: { isNativePlatform: () => true } });
      await clickLink(nativeUrl);
      Reflect.deleteProperty(dom, 'Capacitor');

      disconnect();
      await clickLink(unavailableUrl);
      expect(external).toEqual([publicUrl, nativeUrl, unavailableUrl]);
      expect(openedTabs).toEqual([DESKTOP_PANEL_MODE]);
      expect(useGuestItemStore.getState().pendingItemByGuest[DESKTOP_GUEST_ID]).toBe(pending);
    } finally {
      disconnect();
      Reflect.deleteProperty(dom, 'Capacitor');
      Reflect.deleteProperty(dom, '__OPENCHAMBER_SURFACE__');
    }
  });

  test('non-Linux servers and unready Linux desktops skip Remote Desktop synchronously and preserve browser-panel fallback', async () => {
    const runtimeKey = getRuntimeKey();
    const desktop = {
      id: DESKTOP_GUEST_ID,
      name: 'Remote Desktop',
      icon: 'computer',
      entry: 'panel/index.html',
      source: 'bundled' as const,
      enabled: true,
      capabilities: { requested: [], granted: [] },
    };
    useUIStore.setState({ workspaceLayout: 'editor', openLinksInBrowserPanel: true });

    // Non-Linux host (macOS/Windows): openLinksInBrowserPanel opens browser panel without flashing Remote Desktop.
    useGuestsStore.getState().replaceCatalog([desktop], runtimeKey, [], 'darwin');
    await clickLink('http://localhost:3000/mac');
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some((tab) => tab.mode === 'browser' && tab.targetPath === 'http://localhost:3000/mac')).toBe(true);
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some((tab) => tab.mode === DESKTOP_PANEL_MODE)).toBe(false);
    expect(useGuestItemStore.getState().pendingItemByGuest[DESKTOP_GUEST_ID]).toBeUndefined();

    // Linux host with missing TigerVNC or browser (desktopUrlReady: false): skips Remote Desktop synchronously.
    useGuestsStore.getState().replaceCatalog([desktop], runtimeKey, [], 'linux');
    useGuestsStore.getState().setDesktopUrlReady(false, runtimeKey);
    await clickLink('http://192.168.1.50:3000/no-vnc');
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some((tab) => tab.mode === 'browser' && tab.targetPath === 'http://192.168.1.50:3000/no-vnc')).toBe(true);
    expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some((tab) => tab.mode === DESKTOP_PANEL_MODE)).toBe(false);
  });
});
