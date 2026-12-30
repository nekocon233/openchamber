import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { OpenCode } from '@opencode/client';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TooltipProvider } from '@/components/ui/tooltip';
import { RuntimeAPIProvider } from '@/contexts/RuntimeAPIProvider';
import { I18nProvider, useI18nStore } from '@/lib/i18n';
import { githubLikeDescriptor, gitlabLikeDescriptor } from '@/lib/source-control/providers/descriptor.fixture';
import { useSourceControlProviderRegistry } from '@/lib/source-control/providers/registry';
import { repositoryBindingOwner } from '@/lib/source-control/repository-binding';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGitStore } from '@/stores/useGitStore';
import { useUIStore } from '@/stores/useUIStore';
import { ChildStoreManager } from '@/sync/child-store';
import { SessionMessageLoader } from '@/sync/session-message-loader';
import { SyncContext, SyncRuntimeContext, type SyncSystem } from '@/sync/sync-runtime-context';
import { createWebAPIs } from '../../../../web/src/api';
import { ContextPanel } from './ContextPanel';

const REPO_DIR = '/repo/musedash2';
const GITLAB_DIR = '/repo/gitlab-app';
const BRANCH_NAME = 'fix/ci-reliability-tr';

describe('ContextPanel PR header title and tabs', () => {
  let browser: Window;
  let root: Root;
  let container: HTMLElement;
  let system: SyncSystem;
  let restoreGlobals: () => void;
  const apis = createWebAPIs();
  const sdk = OpenCode.make({ baseUrl: 'http://context-panel-pr.test', fetch: () => new Promise<Response>(() => undefined) });

  const renderPanel = async (zone: 'left' | 'right' = 'left', overrideApis = apis) => {
    await act(async () => {
      root.render(
        <RuntimeAPIProvider apis={overrideApis}>
          <SyncRuntimeContext.Provider value={system}>
            <SyncContext.Provider value={system}>
              <I18nProvider>
                <TooltipProvider>
                  <ContextPanel zone={zone} />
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
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        callback(0);
        return 0;
      },
      cancelAnimationFrame: () => {},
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

    const childStores = new ChildStoreManager({ seedSessions: () => [] });
    const runtimeKey = 'context-panel-pr-test';
    system = {
      childStores,
      runtimeKey,
      sdk,
      directory: REPO_DIR,
      messageLoader: new SessionMessageLoader(childStores, {
        runtimeKey,
        sdk: { getSessionMessages: async () => ({ items: [], cursor: {} }) },
      }),
      currentDirectory: { get: () => REPO_DIR, subscribe: () => () => {} },
    };

    useI18nStore.getState().setLocale('en');
    useDirectoryStore.setState({ currentDirectory: REPO_DIR });
    useGitStore.setState({
      directories: new Map([
        [REPO_DIR, {
          status: { current: BRANCH_NAME, tracking: null, ahead: 0, behind: 0, files: [], isClean: true },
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
    useUIStore.setState({
      ...useUIStore.getInitialState(),
      workspaceLayout: 'editor',
      layoutAnimations: false,
      contextPanelByDirectory: {},
      contextSurfaceZones: {},
    });
    useUIStore.getState().openContextPanelTab(REPO_DIR, { mode: 'pr' });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useI18nStore.getState().setLocale('en');
    system.messageLoader.dispose();
    system.childStores.disposeAll();
    await browser.happyDOM.close();
    restoreGlobals();
  });

  test('renders a plain Pull Request title with the PR icon and omits the branch name and tab strip when only the PR list is open', async () => {
    await renderPanel('left');

    const header = container.querySelector('header');
    expect(header).not.toBeNull();
    expect(header?.textContent).toContain('Pull Request');
    expect(header?.textContent).not.toContain(BRANCH_NAME);
    expect(header?.querySelector('[role="tablist"]')).toBeNull();
    expect(header?.querySelector('[role="tab"]')).toBeNull();
    expect(header?.querySelector('use[href="#oc-git-pull-request"]')).not.toBeNull();
    expect(header?.querySelector('use[href="#oc-git-branch"]')).toBeNull();

    await act(async () => {
      useI18nStore.getState().setLocale('zh-CN');
    });
    expect(header?.textContent).toContain('拉取请求');
    expect(header?.textContent).not.toContain(BRANCH_NAME);
  });

  test('switches to a tab strip titled Pull Request when a tracker item tab is opened and returns to a plain title after closing it', async () => {
    await renderPanel('left');

    await act(async () => {
      useUIStore.getState().openContextPanelTab(REPO_DIR, {
        mode: 'pr',
        targetPath: 'https://github.com/acme/musedash2/issues/9',
        label: '#9',
      });
    });

    const header = container.querySelector('header');
    const tabs = [...(header?.querySelectorAll('[role="tab"]') ?? [])];
    expect(tabs).toHaveLength(2);
    expect(tabs[0]?.textContent).toContain('Pull Request');
    expect(tabs[0]?.textContent).not.toContain(BRANCH_NAME);
    expect(tabs[0]?.querySelector('use[href="#oc-git-pull-request"]')).not.toBeNull();
    expect(tabs[0]?.querySelector('use[href="#oc-git-branch"]')).toBeNull();
    const closeControlSelector = '[role="button"][aria-label*="Close"], button[aria-label*="Close"]';
    expect(tabs[0]?.parentElement?.querySelector(closeControlSelector)).toBeNull();
    expect(tabs[1]?.textContent).toContain('#9');
    expect(tabs[1]?.parentElement?.querySelector(closeControlSelector)).not.toBeNull();

    const trackerTab = useUIStore.getState().contextPanelByDirectory[REPO_DIR]?.tabs.find((tab) => tab.targetPath !== null);
    expect(trackerTab).toBeDefined();
    await act(async () => {
      if (trackerTab) useUIStore.getState().closeContextPanelTab(REPO_DIR, trackerTab.id);
    });

    expect(header?.querySelector('[role="tablist"]')).toBeNull();
    expect(header?.querySelector('[role="tab"]')).toBeNull();
    expect(header?.textContent).toContain('Pull Request');
    expect(header?.textContent).not.toContain(BRANCH_NAME);
  });

  test('renders Merge Request in both plain header and multi-tab base tab for GitLab repositories', async () => {
    const previousProviders = useSourceControlProviderRegistry.getState();
    const github = githubLikeDescriptor();
    const gitlab = gitlabLikeDescriptor();
    useSourceControlProviderRegistry.setState({
      ordered: [github, gitlab],
      byId: new Map([[github.id, github], [gitlab.id, gitlab]]),
      status: 'ready',
      holdsList: true,
    });
    const endpoint = { displayUrl: 'https://gitlab.com/acme/gitlab-app', fingerprint: 'gitlab-origin' };
    const gitlabApis = {
      ...apis,
      sourceControl: {
        ...apis.sourceControl,
        repositoryBinding: async () => ({
          status: 'bound' as const,
          revision: 1,
          repository: {
            supported: true,
            repositoryId: 'gitlab-app',
            configRevision: 'rev',
            bare: false,
            remotes: [{ name: 'origin', fetch: endpoint, push: endpoint }],
          },
          binding: {
            repositoryId: 'gitlab-app',
            configRevision: 'rev',
            revision: 1,
            state: 'bound' as const,
            providers: [{
              provider: 'gitlab' as const,
              instance: 'gitlab.com',
              accountId: 'gitlab.com#1',
              primaryRemote: 'origin',
              readiness: 'ready' as const,
              endpoint,
            }],
            remotes: [],
            auxiliary: [],
          },
        }),
      },
    };
    useDirectoryStore.setState({ currentDirectory: GITLAB_DIR });
    useUIStore.getState().openContextPanelTab(GITLAB_DIR, { mode: 'pr' });

    try {
      await renderPanel('left', gitlabApis);
      for (let i = 0; i < 20 && !container.querySelector('header')?.textContent?.includes('Merge Request'); i += 1) {
        await act(async () => { await Promise.resolve(); });
      }

      const header = container.querySelector('header');
      expect(header?.textContent).toContain('Merge Request');
      expect(header?.textContent).not.toContain(BRANCH_NAME);
      expect(header?.querySelector('[role="tablist"]')).toBeNull();

      await act(async () => {
        useI18nStore.getState().setLocale('zh-CN');
      });
      expect(header?.textContent).toContain('合并请求');

      await act(async () => {
        useUIStore.getState().openContextPanelTab(GITLAB_DIR, {
          mode: 'pr',
          targetPath: 'https://gitlab.com/acme/gitlab-app/-/issues/9',
          label: '#9',
        });
      });
      const tabs = [...(header?.querySelectorAll('[role="tab"]') ?? [])];
      expect(tabs).toHaveLength(2);
      expect(tabs[0]?.textContent).toContain('合并请求');
      expect(tabs[0]?.textContent).not.toContain(BRANCH_NAME);
    } finally {
      repositoryBindingOwner.reset();
      useSourceControlProviderRegistry.setState(previousProviders, true);
    }
  });
});
