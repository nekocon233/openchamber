import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { OpenCode } from '@opencode/client';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nProvider, useI18n } from '@/lib/i18n';
import type { Session } from '@/lib/opencode/model';
import type { SpaceEntry } from '@/lib/spaces/spaces-api';
import { TooltipProvider } from '@/components/ui/tooltip';
import { RuntimeAPIProvider } from '@/contexts/RuntimeAPIProvider';
import { createWebAPIs } from '../../../../web/src/api';
import { useUIStore } from '@/stores/useUIStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useGitStore } from '@/stores/useGitStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSpacesStore } from '@/lib/spaces/spaces-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { ChildStoreManager } from '@/sync/child-store';
import { SessionMessageLoader } from '@/sync/session-message-loader';
import { SyncContext, SyncRuntimeContext, type SyncSystem } from '@/sync/sync-runtime-context';
import { useWindowControlsOverlayLayout } from '@/hooks/useWindowControlsOverlayLayout';
import { renderFileImageFullscreen } from '@/components/views/files/view/renderFileImageFullscreen';
import { Header } from './Header';
import { setChatHeaderHost } from './workspaceHosts';
import { useHideEditorTopHeader } from './workspaceLayout';

const HOST_DIR = '/repo/musedash2';
const SPACE_ID = '0123456789ab';
const SPACE_DIR = `/spaces/${SPACE_ID}`;
const PROJECT_LABEL = 'Musedash2';
const BRANCH_LABEL = 'fix/ci-api-retry-node24';

type MockWcoController = {
  setState: (next: { matches: boolean; visible: boolean; x?: number; width?: number; height: number }) => void;
};

const installMockWco = (
  browser: Window,
  initial: { matches: boolean; visible: boolean; x?: number; width?: number; height: number },
): MockWcoController => {
  let state = { x: 80, width: 900, ...initial };
  const mqListeners = new Set<() => void>();
  const wcoListeners = new Set<() => void>();

  const originalMatchMedia = browser.matchMedia.bind(browser);
  Object.defineProperty(browser, 'matchMedia', {
    configurable: true,
    value: (query: string) => {
      if (query === '(display-mode: window-controls-overlay)') {
        return {
          media: query,
          get matches() { return state.matches; },
          addEventListener: (_type: string, listener: () => void) => { mqListeners.add(listener); },
          removeEventListener: (_type: string, listener: () => void) => { mqListeners.delete(listener); },
        };
      }
      return originalMatchMedia(query);
    },
  });

  Object.defineProperty(browser.navigator, 'windowControlsOverlay', {
    configurable: true,
    value: {
      get visible() { return state.visible; },
      getTitlebarAreaRect: () => ({ x: state.x, width: state.width, height: state.height }),
      addEventListener: (_type: string, listener: () => void) => { wcoListeners.add(listener); },
      removeEventListener: (_type: string, listener: () => void) => { wcoListeners.delete(listener); },
    },
  });

  return {
    setState: (next) => {
      state = { x: 80, width: 900, ...next };
      for (const listener of mqListeners) listener();
      for (const listener of wcoListeners) listener();
    },
  };
};

const EditorTopBarHarness: React.FC = () => {
  useWindowControlsOverlayLayout();
  const hideEditorTopHeader = useHideEditorTopHeader();
  return (
    <div data-hide-editor-top-header={hideEditorTopHeader ? 'true' : 'false'}>
      <Header />
      <div ref={setChatHeaderHost} data-test-chat-header="" />
    </div>
  );
};

describe('Header editor top bar hiding', () => {
  let browser: Window;
  let root: Root;
  let container: HTMLElement;
  let system: SyncSystem;
  let restoreGlobals: () => void;
  let headerHeight = 40;

  const apis = createWebAPIs();
  const sdk = OpenCode.make({ baseUrl: 'http://editor-header.test', fetch: () => new Promise<Response>(() => undefined) });

  const seedSession = (directory: string) => {
    const project = {
      id: 'proj-musedash2',
      path: HOST_DIR,
      label: PROJECT_LABEL,
      addedAt: 1,
      lastOpenedAt: 1,
    };
    useProjectsStore.setState({
      projects: [project],
      activeProjectId: project.id,
    });
    useGitStore.setState({
      directories: new Map([
        [directory, {
          status: { current: BRANCH_LABEL, tracking: null, ahead: 0, behind: 0, files: [], isClean: true },
          branches: null,
          log: null,
          identity: null,
          isGitRepo: true,
          repoUnreadable: null,
          linesOwed: false,
          indexRevision: 0,
          lastRepoCheckAt: Date.now(),
          isLoadingStatus: false,
          isLoadingLog: false,
          isLoadingBranches: false,
          isLoadingIdentity: false,
          lastStatusFetch: Date.now(),
          lastStatusChange: Date.now(),
          lastLogFetch: 0,
          logMaxCount: 25,
          lastBranchesFetch: 0,
          lastIdentityFetch: 0,
          askedRemoteOnlyBranches: [],
          diffCache: new Map(),
        }],
      ]),
    });
    const session: Session = {
      id: 'sess-1',
      cost: 0,
      projectID: project.id,
      directory,
      title: 'Inspect CI failures',
      time: { created: 1, updated: 1 },
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    };
    useGlobalSessionsStore.setState({
      activeSessions: [session],
      archivedSessions: [],
      entityById: new Map([[session.id, session]]),
    });
    useSessionUIStore.setState({
      currentSessionId: session.id,
      currentSessionDirectory: directory,
      newSessionDraft: {
        ...useSessionUIStore.getInitialState().newSessionDraft,
        open: false,
      },
    });
  };

  const seedSpaceActions = () => {
    useUIStore.setState({ isolatedSpacesEnabled: true });
    const entry: SpaceEntry = {
      id: SPACE_ID,
      name: 'Feature space',
      placeId: 'local',
      machine: null,
      projectDirectory: HOST_DIR,
      directory: SPACE_DIR,
      projectFolder: { path: HOST_DIR, found: true },
      state: 'running',
      stoppedIdle: false,
      step: 'ready',
      failure: null,
      network: null,
      grants: [],
      access: 'needs_access',
      needsAccess: [],
      accessFailures: [],
      damage: null,
      setup: null,
    };
    useSpacesStore.setState({
      journey: new Map([[SPACE_ID, entry]]),
      actions: new Map(),
      creationAccess: new Map(),
    });
  };

  const renderHarness = async () => {
    await act(async () => {
      root.render(
        <RuntimeAPIProvider apis={apis}>
          <SyncRuntimeContext.Provider value={system}>
            <SyncContext.Provider value={system}>
              <I18nProvider>
                <TooltipProvider>
                  <EditorTopBarHarness />
                </TooltipProvider>
              </I18nProvider>
            </SyncContext.Provider>
          </SyncRuntimeContext.Provider>
        </RuntimeAPIProvider>,
      );
      await Promise.resolve();
    });
  };

  beforeEach(() => {
    headerHeight = 40;
    browser = new Window({ url: 'http://localhost', width: 1280, height: 800 });
    const globals = {
      window: browser,
      document: browser.document,
      navigator: browser.navigator,
      localStorage: browser.localStorage,
      Node: browser.Node,
      Element: browser.Element,
      HTMLElement: browser.HTMLElement,
      Event: browser.Event,
      CustomEvent: browser.CustomEvent,
      MouseEvent: browser.MouseEvent,
      PointerEvent: browser.PointerEvent,
      KeyboardEvent: browser.KeyboardEvent,
      MutationObserver: browser.MutationObserver,
      ResizeObserver: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
      requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
      cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
      getComputedStyle: browser.getComputedStyle.bind(browser),
      fetch: () => new Promise<Response>(() => undefined),
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const originals = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    restoreGlobals = () => {
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    };

    Object.defineProperty(browser.HTMLElement.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: function (this: HTMLElement) {
        const height = this.tagName === 'HEADER' ? headerHeight : 0;
        return { height, width: 1280, top: 0, left: 0, right: 1280, bottom: height, x: 0, y: 0, toJSON: () => ({}) };
      },
    });

    const childStores = new ChildStoreManager({ seedSessions: () => [] });
    const runtimeKey = 'editor-header-test';
    system = {
      childStores,
      runtimeKey,
      sdk,
      directory: HOST_DIR,
      messageLoader: new SessionMessageLoader(childStores, {
        runtimeKey,
        sdk: { getSessionMessages: async () => ({ items: [], cursor: {} }) },
      }),
      currentDirectory: { get: () => HOST_DIR, subscribe: () => () => {} },
    };

    useUIStore.setState({
      workspaceLayout: 'editor',
      sessionTabsEnabled: false,
      isSidebarOpen: false,
      isolatedSpacesEnabled: false,
    });
    seedSession(HOST_DIR);

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    setChatHeaderHost(null);
    system.messageLoader.dispose();
    system.childStores.disposeAll();
    await browser.happyDOM.close();
    restoreGlobals();
  });

  test('collapses the top header bar on web and non-WCO desktop PWA, hides project and branch, and moves space actions into the chat header', async () => {
    seedSession(SPACE_DIR);
    seedSpaceActions();

    await renderHarness();

    expect(document.querySelector('[data-hide-editor-top-header]')?.getAttribute('data-hide-editor-top-header')).toBe('true');
    expect(document.querySelector('header[data-theme-part="header"]')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--oc-header-height')).toBe('0px');

    const chatHeader = document.querySelector('[data-test-chat-header]');
    expect(chatHeader?.textContent).toContain('Inspect CI failures');
    expect(chatHeader?.textContent).not.toContain(PROJECT_LABEL);
    expect(chatHeader?.textContent).not.toContain(BRANCH_LABEL);
    const applyButton = chatHeader?.querySelector('button[aria-label="Apply changes"]');
    expect(applyButton).not.toBeNull();
    expect(applyButton?.textContent?.trim()).toBe('');
    expect(chatHeader?.querySelector('button[aria-label="A model key is missing. Grant access."]')).not.toBeNull();
  });

  test('keeps the top titlebar in Electron without project or branch text while placing space actions in the chat header', async () => {
    Object.assign(browser, {
      __OPENCHAMBER_ELECTRON__: { runtime: 'electron' },
      __OPENCHAMBER_PLATFORM__: 'darwin',
    });
    seedSession(SPACE_DIR);
    seedSpaceActions();

    await renderHarness();

    expect(document.querySelector('[data-hide-editor-top-header]')?.getAttribute('data-hide-editor-top-header')).toBe('false');
    const topHeader = document.querySelector('header[data-theme-part="header"]');
    expect(topHeader).not.toBeNull();
    expect(topHeader?.textContent).not.toContain(PROJECT_LABEL);
    expect(topHeader?.textContent).not.toContain(BRANCH_LABEL);
    expect(topHeader?.querySelector('button[aria-label="Apply changes"]')).toBeNull();
    expect(topHeader?.querySelector('button[aria-label="A model key is missing. Grant access."]')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--oc-header-height')).toBe('40px');

    const chatHeader = document.querySelector('[data-test-chat-header]');
    const applyButton = chatHeader?.querySelector('button[aria-label="Apply changes"]');
    expect(applyButton).not.toBeNull();
    expect(applyButton?.textContent?.trim()).toBe('');
    expect(chatHeader?.querySelector('button[aria-label="A model key is missing. Grant access."]')).not.toBeNull();
  });

  test('reacts when Window Controls Overlay toggles on and off in a desktop PWA', async () => {
    const wco = installMockWco(browser, { matches: true, visible: true, height: 38 });

    await renderHarness();

    expect(document.querySelector('[data-hide-editor-top-header]')?.getAttribute('data-hide-editor-top-header')).toBe('false');
    const topHeader = document.querySelector('header[data-theme-part="header"]');
    expect(topHeader).not.toBeNull();
    expect(topHeader?.textContent).not.toContain(PROJECT_LABEL);
    expect(topHeader?.textContent).not.toContain(BRANCH_LABEL);
    expect(document.documentElement.style.getPropertyValue('--oc-header-height')).toBe('40px');
    expect(document.documentElement.style.getPropertyValue('--oc-wco-titlebar-height')).toBe('38px');

    await act(async () => {
      wco.setState({ matches: false, visible: false, height: 0 });
    });

    expect(document.querySelector('[data-hide-editor-top-header]')?.getAttribute('data-hide-editor-top-header')).toBe('true');
    expect(document.querySelector('header[data-theme-part="header"]')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--oc-header-height')).toBe('0px');
    expect(document.documentElement.style.getPropertyValue('--oc-wco-titlebar-height')).toBe('0px');

    await act(async () => {
      wco.setState({ matches: true, visible: true, height: 38 });
    });

    expect(document.querySelector('[data-hide-editor-top-header]')?.getAttribute('data-hide-editor-top-header')).toBe('false');
    expect(document.querySelector('header[data-theme-part="header"]')).not.toBeNull();
    expect(document.documentElement.style.getPropertyValue('--oc-header-height')).toBe('40px');
  });

  test('keeps the top header without project or branch text in an iPad standalone PWA', async () => {
    const originalMatchMedia = browser.matchMedia.bind(browser);
    Object.defineProperty(browser, 'matchMedia', {
      configurable: true,
      value: (query: string) => {
        if (query === '(display-mode: standalone)') {
          return { media: query, matches: true, addEventListener: () => {}, removeEventListener: () => {} };
        }
        if (query === '(pointer: coarse)' || query === '(hover: none)') {
          return { media: query, matches: false, addEventListener: () => {}, removeEventListener: () => {} };
        }
        return originalMatchMedia(query);
      },
    });
    Object.defineProperty(browser.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    });
    Object.defineProperty(browser.navigator, 'maxTouchPoints', { configurable: true, value: 5 });

    await renderHarness();

    expect(document.querySelector('[data-hide-editor-top-header]')?.getAttribute('data-hide-editor-top-header')).toBe('false');
    const topHeader = document.querySelector('header[data-theme-part="header"]');
    expect(topHeader).not.toBeNull();
    expect(topHeader?.textContent).not.toContain(PROJECT_LABEL);
    expect(topHeader?.textContent).not.toContain(BRANCH_LABEL);
  });

  test('collapses the top header on a touchscreen desktop laptop standalone PWA without WCO', async () => {
    const originalMatchMedia = browser.matchMedia.bind(browser);
    Object.defineProperty(browser, 'matchMedia', {
      configurable: true,
      value: (query: string) => {
        if (query === '(display-mode: standalone)') {
          return { media: query, matches: true, addEventListener: () => {}, removeEventListener: () => {} };
        }
        if (query === '(pointer: coarse)' || query === '(hover: none)') {
          return { media: query, matches: false, addEventListener: () => {}, removeEventListener: () => {} };
        }
        return originalMatchMedia(query);
      },
    });
    Object.defineProperty(browser.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
    });
    Object.defineProperty(browser.navigator, 'platform', { configurable: true, value: 'Win32' });
    Object.defineProperty(browser.navigator, 'maxTouchPoints', { configurable: true, value: 10 });

    await renderHarness();

    expect(document.querySelector('[data-hide-editor-top-header]')?.getAttribute('data-hide-editor-top-header')).toBe('true');
    expect(document.querySelector('header[data-theme-part="header"]')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--oc-header-height')).toBe('0px');
  });

  test('restores the full header, labeled space apply button, and project metadata synchronously when switching from editor to classic layout', async () => {
    seedSession(SPACE_DIR);
    seedSpaceActions();
    let observedHeightDuringLayout = '';
    const LayoutHeightProbe: React.FC = () => {
      const workspaceLayout = useUIStore((state) => state.workspaceLayout);
      React.useLayoutEffect(() => {
        if (workspaceLayout === 'classic') {
          observedHeightDuringLayout = document.documentElement.style.getPropertyValue('--oc-header-height');
        }
      }, [workspaceLayout]);
      return null;
    };

    await act(async () => {
      root.render(
        <RuntimeAPIProvider apis={apis}>
          <SyncRuntimeContext.Provider value={system}>
            <SyncContext.Provider value={system}>
              <I18nProvider>
                <TooltipProvider>
                  <EditorTopBarHarness />
                  <LayoutHeightProbe />
                </TooltipProvider>
              </I18nProvider>
            </SyncContext.Provider>
          </SyncRuntimeContext.Provider>
        </RuntimeAPIProvider>,
      );
      await Promise.resolve();
    });

    expect(document.querySelector('header[data-theme-part="header"]')).toBeNull();
    expect(document.documentElement.style.getPropertyValue('--oc-header-height')).toBe('0px');

    await act(async () => {
      useUIStore.getState().setWorkspaceLayout('classic');
    });

    const topHeader = document.querySelector('header[data-theme-part="header"]');
    expect(topHeader).not.toBeNull();
    expect(topHeader?.textContent).toContain('Inspect CI failures');
    expect(topHeader?.textContent).toContain(PROJECT_LABEL);
    expect(topHeader?.textContent).toContain('Feature space');
    const applyButton = topHeader?.querySelector('button[aria-label="Apply changes"]');
    expect(applyButton?.textContent).toContain('Apply changes');
    expect(observedHeightDuringLayout).toBe('40px');
    expect(document.documentElement.style.getPropertyValue('--oc-header-height')).toBe('40px');

    await act(async () => {
      seedSession(HOST_DIR);
    });
    expect(document.querySelector('header[data-theme-part="header"]')?.textContent).toContain(BRANCH_LABEL);
  });

  test('keeps a 2.5rem minimum bar height in fullscreen image preview when --oc-header-height is 0px', async () => {
    document.documentElement.style.setProperty('--oc-header-height', '0px');
    let capturedBarClass = '';
    const FullscreenHost: React.FC = () => {
      const { t } = useI18n();
      return renderFileImageFullscreen({
        artifacts: {
          renderFileErrorState: () => null,
          renderImageArtifact: (_file, options) => {
            capturedBarClass = options?.barClassName ?? '';
            return <div data-test-fullscreen-bar="" className={options?.barClassName} />;
          },
        },
        fileDocument: { fileError: null, fileLoading: false },
        imageFullscreen: { closeTabTarget: () => undefined, open: true, setOpen: () => {} },
        tabs: { selectedFile: { name: 'shot.png', path: '/repo/musedash2/shot.png', type: 'file', extension: 'png' } },
        t,
      });
    };

    await act(async () => {
      root.render(
        <I18nProvider>
          <TooltipProvider>
            <FullscreenHost />
          </TooltipProvider>
        </I18nProvider>,
      );
    });

    expect(capturedBarClass).toContain('min-h-[max(2.5rem,var(--oc-header-height,56px))]');
  });
});
