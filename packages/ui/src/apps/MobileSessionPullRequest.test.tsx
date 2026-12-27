import React, { act } from 'react';
import { afterEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';
import { SyncProvider } from '@/sync/sync-context';
import type { GitStatus } from '@/lib/api/types';
import type {
  ChangeRequest,
  ChangeRequestStatus,
  PageResult,
  Project,
  SourceControlAuthStatus,
  SourceControlIdentity,
  SourceControlUser,
} from '@/lib/source-control/types';
import { z } from 'zod';
import { DedicatedMobileAppProvider } from './mobileAppContext';

const ACCOUNT_ID = 'github.com#7';
const ENDPOINT = { displayUrl: 'https://github.com/upstream/project', fingerprint: 'origin-fetch' };
const USER: SourceControlUser = { provider: 'github', instance: 'github.com', id: '7', username: 'octocat' };
const CONNECTED: SourceControlAuthStatus = {
  provider: 'github',
  instance: 'github.com',
  status: 'connected',
  connected: true,
  user: USER,
  accounts: [{
    id: ACCOUNT_ID,
    credentialId: ACCOUNT_ID,
    credentialRevision: 1,
    providerUserId: ACCOUNT_ID,
    providerUserStatus: 'available',
    user: USER,
    current: true,
    source: 'oauth',
    status: 'valid',
  }],
};
const GITHUB: SourceControlIdentity = { provider: 'github', instance: 'github.com' };
const UPSTREAM: Project = {
  ...GITHUB,
  id: 'upstream/project',
  owner: 'upstream',
  name: 'project',
  url: 'https://github.com/upstream/project',
};
const HEAD_SHA = 'b'.repeat(40);
const PR_URL = 'https://github.com/upstream/project/pull/42';
const PUBLISHED_PR: ChangeRequest = {
  ...GITHUB,
  id: 'upstream/project#42',
  number: 42,
  project: UPSTREAM,
  title: 'Session PR detail navigation',
  url: PR_URL,
  state: 'open',
  draft: false,
  head: 'feature/detail-tab',
  base: 'main',
  headSha: HEAD_SHA,
};

const SYNC_SDK = OpenCode.make({
  baseUrl: 'http://opencode.test',
  fetch: async () => new Response('[]', { headers: { 'content-type': 'application/json' } }),
});

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

const actionPayloadSchema = z.object({
  verdict: z.string().optional(),
  method: z.string().optional(),
});

async function readActionPayload(input: RequestInfo | URL, init?: RequestInit) {
  const req = input instanceof Request ? input.clone() : new Request(new URL(String(input), 'http://localhost'), init);
  const parsed = actionPayloadSchema.safeParse(await req.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

async function mountMobileSessionPrApp(options: {
  installedPwa: boolean;
  projectDirectory: string;
  sessionDirectory?: string;
  repositoryId: string;
  worktreeBindingRevision?: number;
  delayBindingUntilReleased?: boolean;
}) {
  const projectDirectory = options.projectDirectory;
  const directory = options.sessionDirectory ?? projectDirectory;
  const dom = new Window({ url: 'http://localhost/mobile.html' });
  dom.happyDOM.setWindowSize({ width: 390, height: 844 });
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const globals = {
    window: dom,
    document: dom.document,
    navigator: dom.navigator,
    location: dom.location,
    localStorage: dom.localStorage,
    Element: dom.Element,
    HTMLElement: dom.HTMLElement,
    HTMLImageElement: dom.HTMLImageElement,
    HTMLInputElement: dom.HTMLInputElement,
    HTMLTextAreaElement: dom.HTMLTextAreaElement,
    Node: dom.Node,
    customElements: dom.customElements,
    CSSStyleSheet: dom.CSSStyleSheet,
    Event: dom.Event,
    CustomEvent: dom.CustomEvent,
    KeyboardEvent: dom.KeyboardEvent,
    MouseEvent: dom.MouseEvent,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
    IntersectionObserver: dom.IntersectionObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    },
    cancelAnimationFrame: () => {},
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [name, value] of Object.entries(globals)) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  Object.defineProperty(window, '__OPENCHAMBER_SURFACE__', { configurable: true, writable: true, value: 'mobile' });
  Object.defineProperty(window.navigator, 'standalone', { configurable: true, writable: true, value: options.installedPwa });
  const externalUrls: string[] = [];
  Object.defineProperty(dom, 'open', { value: (url: string) => { externalUrls.push(url); return dom; } });

  const originalFetch = globalThis.fetch;
  const pendingReviews: Array<(response: Response) => void> = [];
  const pendingMerges: Array<(response: Response) => void> = [];
  const reviewPayloads: Array<z.infer<typeof actionPayloadSchema> | null> = [];
  const mergePayloads: Array<z.infer<typeof actionPayloadSchema> | null> = [];
  const directChangeRequests: Array<{ number: number; owner: string; repo: string }> = [];
  let releaseBinding: (() => void) | null = null;
  let holdBinding = Boolean(options.delayBindingUntilReleased);

  const inFlight = new Set<Promise<void>>();
  const track = (input: RequestInfo | URL, promise: Promise<Response>) => {
    const pathname = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname;
    if (pathname === '/api/session-folders' || pathname === '/api/source-control/github/pr/review' || pathname === '/api/source-control/github/pr/merge') {
      return promise;
    }
    const done = promise.then(() => undefined, () => undefined).finally(() => { inFlight.delete(done); });
    inFlight.add(done);
    return promise;
  };
  const handleFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname === '/api/fs/home') return Response.json({ home: '/home/fixture' });
    if (url.pathname === '/api/fs/git-dirs') return Response.json({ repositories: [] });
    if (url.pathname === '/api/session-folders') return new Promise<Response>(() => {});
    switch (url.pathname) {
      case '/api/git/remotes': return Response.json([]);
      case '/api/git/identities': return Response.json([]);
      case '/api/git/global-identity': return Response.json(null);
      case '/api/git/branch-base': return Response.json({ base: 'main' });
      case '/api/source-control/binding': {
        const reqDir = url.searchParams.get('directory');
        if (holdBinding && reqDir === directory) {
          await new Promise<void>((resolve) => { releaseBinding = resolve; });
        }
        const revision = reqDir === directory && options.worktreeBindingRevision
          ? options.worktreeBindingRevision
          : 1;
        return Response.json({
          status: 'bound',
          revision,
          repository: {
            supported: true,
            repositoryId: options.repositoryId,
            configRevision: 'rev',
            bare: false,
            remotes: [{ name: 'origin', fetch: ENDPOINT, push: ENDPOINT }],
          },
          binding: {
            repositoryId: options.repositoryId,
            configRevision: 'rev',
            revision,
            state: 'bound',
            providers: [{
              provider: 'github',
              instance: 'github.com',
              accountId: ACCOUNT_ID,
              primaryRemote: 'origin',
              readiness: 'ready',
              endpoint: ENDPOINT,
            }],
            remotes: [],
            auxiliary: [],
          },
        });
      }
      case '/api/source-control/github/capabilities':
        return Response.json({
          identity: GITHUB,
          authentication: true,
          multipleAccounts: true,
          projects: true,
          issues: true,
          changeRequests: true,
          mergeChangeRequests: true,
          mergeMethods: ['squash', 'merge', 'rebase'],
          forceMergeChangeRequests: false,
          draftChangeRequests: true,
          draftConversion: true,
          ci: true,
        });
      case '/api/source-control/github/pr/status': return Response.json({
        identity: GITHUB,
        project: UPSTREAM,
        branch: url.searchParams.get('branch') ?? '',
        changeRequest: PUBLISHED_PR,
      } satisfies ChangeRequestStatus);
      case '/api/source-control/github/pulls/list':
        return Response.json({ items: [PUBLISHED_PR], page: 1, hasMore: false } satisfies PageResult<ChangeRequest>);
      case '/api/walkthrough/pr-files':
        return Response.json({
          mode: 'files',
          headSha: HEAD_SHA,
          files: [{
            path: 'packages/ui/src/example.ts',
            status: 'M',
            insertions: 1,
            deletions: 1,
            patch: 'diff --git a/packages/ui/src/example.ts b/packages/ui/src/example.ts\nindex 1111111..2222222 100644\nBinary files a/packages/ui/src/example.ts and b/packages/ui/src/example.ts differ\n',
          }],
        });
      case '/api/source-control/github/pr/review/state':
        return Response.json({
          connected: true,
          headSha: HEAD_SHA,
          viewerIsAuthor: false,
          viewerCommentedPaths: [],
          truncated: false,
          threads: [],
          draft: null,
        });
      case '/api/source-control/github/pr/review/pending':
        return Response.json({ headSha: HEAD_SHA, open: true, ownPull: false, review: null });
      case '/api/source-control/github/pr/review': {
        reviewPayloads.push(await readActionPayload(input, init));
        return new Promise<Response>((resolve) => { pendingReviews.push(resolve); });
      }
      case '/api/source-control/github/pr/merge': {
        mergePayloads.push(await readActionPayload(input, init));
        return new Promise<Response>((resolve) => { pendingMerges.push(resolve); });
      }
      case '/api/source-control/github/references':
        return Response.json({
          connected: true,
          scope: 'network',
          repo: { owner: 'upstream', repo: 'project', url: ENDPOINT.displayUrl },
          items: [{
            kind: 'pull',
            number: 42,
            title: PUBLISHED_PR.title,
            url: PR_URL,
            body: 'PR body content for mobile review.',
            bodyTruncated: false,
            state: 'open',
            draft: false,
            author: { login: 'octocat' },
            labels: [],
            commentCount: 0,
            createdAt: '2026-12-27T08:00:00Z',
            updatedAt: '2026-12-27T08:00:00Z',
            head: PUBLISHED_PR.head,
            base: PUBLISHED_PR.base,
            headSha: HEAD_SHA,
            headRepo: null,
            sourceRepo: { owner: 'upstream', repo: 'project', source: 'origin' },
          }],
          cursor: null,
          hasMore: false,
          total: 1,
        });
      case '/api/source-control/github/references/detail':
        return Response.json({
          connected: true,
          detail: {
            number: 42,
            body: 'PR body content for mobile review.',
            comments: [],
            commentTotal: 0,
            pull: {
              reviewDecision: null,
              reviewers: [],
              reviews: [],
              additions: 1,
              deletions: 1,
              changedFiles: 1,
              commits: [],
              commitTotal: 1,
            },
          },
        });
      case '/api/source-control/github/pr/statuses':
        return Response.json({ connected: true, statuses: [] });
      default:
        return Response.json({});
    }
  };
  globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => track(input, handleFetch(input, init)), originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../web/src/api/index');
  const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
  const { useGitStore } = await import('@/stores/useGitStore');
  const { useProjectsStore } = await import('@/stores/useProjectsStore');
  const { pullRequestNavigationKey, usePullRequestSelectionStore } = await import('@/stores/usePullRequestSelectionStore');
  const { useSourceBoardStore } = await import('@/stores/useSourceBoardStore');
  const { getSourceControlAuthKey, useSourceControlAuthStore } = await import('@/stores/useSourceControlAuthStore');
  const { useUIStore } = await import('@/stores/useUIStore');
  const { useSourceControlProviderRegistry } = await import('@/lib/source-control/providers/registry');
  const { githubLikeDescriptor } = await import('@/lib/source-control/providers/descriptor.fixture');
  const { useSessionUIStore } = await import('@/sync/session-ui-store');
  const { useOpenChatLink } = await import('@/components/chat/useOpenChatLink');
  const { ReferenceLinkChipButton } = await import('@/components/chat/message/parts/ReferenceLinkChipButton');
  const { useWorkStatusNavigation } = await import('@/components/chat/work-status/useWorkStatusNavigation');
  const { MobileSourceBoard } = await import('@/components/sourceBoard/SourceBoardView');
  await import('./MobilePullRequestReview');
  const { MobileChangesPane } = await import('./MobileChangesSurface');
  const { getRuntimeKey } = await import('@/lib/runtime-switch');

  const worktreesByProject = new Map();
  if (directory !== projectDirectory) {
    worktreesByProject.set(projectDirectory, [{
      path: directory,
      branch: 'feature/detail-tab',
      name: 'wt',
      projectDirectory,
    }]);
  }
  useDirectoryStore.setState({ currentDirectory: directory, homeDirectory: '/home/fixture' });
  useProjectsStore.setState({ projects: [{ id: 'proj-1', path: projectDirectory, addedAt: 1 }], activeProjectId: 'proj-1' });
  useSessionUIStore.setState({
    currentSessionId: 'session-1',
    currentSessionDirectory: directory,
    availableWorktreesByProject: worktreesByProject,
    newSessionDraft: { ...useSessionUIStore.getInitialState().newSessionDraft },
  });
  usePullRequestSelectionStore.getState().resetOpenRequests();
  usePullRequestSelectionStore.setState({
    diffRequests: new Map(),
    diffReturnTargets: new Map(),
    returnRequests: new Map(),
    changesRepositories: new Map(),
    selections: new Map(),
  });
  useSourceBoardStore.setState({ choices: {}, repositoryFocus: null, linearFocus: null, trackerFocus: null });
  useUIStore.setState({ isMobile: true, openTrackerLinksOnBoard: true });
  useSourceControlAuthStore.setState({
    entries: { [getSourceControlAuthKey(GITHUB)]: { status: CONNECTED, isLoading: false, hasChecked: true } },
  });
  const baseGitHub = githubLikeDescriptor();
  const servedGitHub = {
    ...baseGitHub,
    features: {
      ...baseGitHub.features,
      reviews: true,
      reviewDrafts: true,
      referenceSearch: true,
      referenceDetail: true,
      listStatuses: true,
    },
  };
  useSourceControlProviderRegistry.setState({
    ordered: [servedGitHub],
    byId: new Map([[servedGitHub.id, servedGitHub]]),
    status: 'ready',
    holdsList: true,
  });

  const status: GitStatus = {
    current: 'feature/detail-tab',
    tracking: null,
    ahead: 0,
    behind: 0,
    files: [],
    isClean: true,
    diffStats: { staged: {}, working: {} },
  };
  useGitStore.getState().setActiveDirectory(projectDirectory);
  useGitStore.getState().setActiveDirectory(directory);
  const now = Date.now();
  const directories = new Map(useGitStore.getState().directories);
  for (const dir of new Set([projectDirectory, directory])) {
    const previous = useGitStore.getState().getDirectoryState(dir);
    if (!previous) continue;
    directories.set(dir, {
      ...previous,
      status,
      isGitRepo: true,
      branches: {
        all: ['feature/detail-tab', 'main', 'remotes/origin/main'],
        current: 'feature/detail-tab',
        branches: {},
        defaultBranches: { origin: 'main' },
      },
      log: { all: [], latest: null, total: 0 },
      identity: { userName: 'Test Author', userEmail: 'test@example.com' },
      lastStatusFetch: now,
      lastBranchesFetch: now,
      lastLogFetch: now,
      lastIdentityFetch: now,
      lastRepoCheckAt: now,
    });
  }
  useGitStore.setState({ directories });

  const apis = createWebAPIs();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  function SessionControls({ onCloseChanges, onOpenChanges }: { onCloseChanges: () => void; onOpenChanges: () => void }) {
    const openChatLink = useOpenChatLink(directory);
    const workStatusNav = useWorkStatusNavigation(directory);
    return (
      <>
        <button type="button" data-open-chat-link onClick={() => openChatLink(PR_URL)}>Open chat PR</button>
        <ReferenceLinkChipButton url={PR_URL} chip={{ label: 'PR #42', title: 'PR #42', icon: 'git-pull-request' }} />
        <button
          type="button"
          data-open-status-pr
          onClick={() => workStatusNav.openChangeRequest({
            provider: 'github',
            number: 42,
            repo: { owner: 'upstream', repo: 'project' },
            url: PR_URL,
          })}
        >
          Open Work Status PR
        </button>
        <button
          type="button"
          data-open-status-pr-no-url
          onClick={() => workStatusNav.openChangeRequest({
            provider: 'github',
            number: 42,
            repo: { owner: 'upstream', repo: 'project' },
            url: null,
          })}
        >
          Open Work Status PR no URL
        </button>
        <button
          type="button"
          data-open-status-pr-ghe
          onClick={() => workStatusNav.openChangeRequest({
            provider: 'github',
            number: 42,
            repo: { owner: 'upstream', repo: 'project' },
            url: 'https://ghe.example.com/upstream/project/pull/42',
          })}
        >
          Open Work Status PR GHE
        </button>
        <button type="button" data-close-changes onClick={onCloseChanges}>Close Changes</button>
        <button type="button" data-open-changes onClick={onOpenChanges}>Open Changes</button>
      </>
    );
  }

  function InnerHarness() {
    const [boardOpen, setBoardOpen] = React.useState(false);
    const [changesOpen, setChangesOpen] = React.useState(false);
    const [changesVisited, setChangesVisited] = React.useState(false);
    const actions = React.useMemo(() => ({
      openChanges: () => {
        setChangesVisited(true);
        setChangesOpen(true);
      },
      openFiles: () => {},
      openSourceBoard: () => setBoardOpen(true),
      openWorkspaceTab: () => {},
      openChangeRequest: (options: { number: number; owner: string; repo: string }) => {
        directChangeRequests.push(options);
        setChangesVisited(true);
        setChangesOpen(true);
      },
      closeWorkStatusSheet: () => {},
      openPlan: () => {},
      openSharedPage: () => {},
    }), []);
    return (
      <DedicatedMobileAppProvider actions={actions}>
        <div data-surface-state={boardOpen ? 'board' : changesOpen ? 'changes' : 'chat'}>
          <SessionControls
            onCloseChanges={() => setChangesOpen(false)}
            onOpenChanges={() => { setChangesVisited(true); setChangesOpen(true); }}
          />
          {boardOpen ? (
            <div data-mobile-board>
              <MobileSourceBoard onLeave={() => setBoardOpen(false)} onClose={() => setBoardOpen(false)} />
            </div>
          ) : null}
          {changesVisited ? (
            <div hidden={!changesOpen} data-mobile-changes>
              <MobileChangesPane
                rootDirectory={directory}
                repository={{
                  rootIsGitRepo: true,
                  gitDirectory: directory,
                  nestedRepos: null,
                  nestedRepoSelection: null,
                  repositoryOptions: null,
                  repositoriesKnown: true,
                  unreadable: null,
                }}
                visible={changesOpen}
                onNavigatedToChat={() => setChangesOpen(false)}
              />
            </div>
          ) : null}
        </div>
      </DedicatedMobileAppProvider>
    );
  }

  function TestHarness() {
    return (
      <SyncProvider sdk={SYNC_SDK} directory={directory}>
        <ThemeSystemProvider>
          <I18nProvider>
            <RuntimeAPIContext.Provider value={apis}>
              <InnerHarness />
            </RuntimeAPIContext.Provider>
          </I18nProvider>
        </ThemeSystemProvider>
      </SyncProvider>
    );
  }

  await act(async () => { root.render(<TestHarness />); });

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
    globalThis.fetch = originalFetch;
    await dom.happyDOM.abort();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  const flush = async (rounds = 8) => {
    for (let i = 0; i < rounds; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
  };

  const until = async (predicate: () => boolean, label: string) => {
    for (let i = 0; i < 120 && !predicate(); i += 1) {
      await act(async () => {
        if (inFlight.size > 0) await Promise.race([...inFlight]);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    if (!predicate()) {
      throw new Error(`Timed out waiting for: ${label} | surface=${container.querySelector('[data-surface-state]')?.getAttribute('data-surface-state')} | overview=${container.querySelector('[data-mobile-pr-panel="overview"]')?.hasAttribute('hidden')} | diff=${container.querySelector('[data-mobile-pr-panel="diff"]')?.hasAttribute('hidden')}`);
    }
  };

  const buttonByText = (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')]
    .find((candidate) => candidate.textContent?.trim() === text && !candidate.disabled) ?? null;

  const settleActions = async () => {
    await act(async () => {
      while (pendingReviews.length > 0) {
        pendingReviews.shift()?.(Response.json({ error: 'fixture error' }, { status: 503 }));
      }
      while (pendingMerges.length > 0) {
        pendingMerges.shift()?.(Response.json({ error: 'fixture error' }, { status: 503 }));
      }
    });
    await flush(6);
  };

  return {
    container,
    directory,
    until,
    flush,
    buttonByText,
    settleActions,
    reviewPayloads,
    mergePayloads,
    directChangeRequests,
    externalUrls,
    releaseDelayedBinding: () => {
      holdBinding = false;
      releaseBinding?.();
      releaseBinding = null;
    },
    surfaceState: () => container.querySelector('[data-surface-state]')?.getAttribute('data-surface-state'),
    panelVisible: (panel: 'overview' | 'files' | 'diff') => {
      const node = container.querySelector(`[data-mobile-pr-panel="${panel}"]`);
      return Boolean(node && !node.hasAttribute('hidden'));
    },
    usePullRequestSelectionStore,
    pullRequestNavigationKey,
    runtimeKey: getRuntimeKey(),
    useSessionUIStore,
  };
}

describe('Mobile PWA session PR navigation', () => {
  test('opens on Overview for chat links, chips, and Work Status, re-opens Overview for the same PR, and returns on Approve, Request changes, and Squash merge in installed PWA', async () => {
    const app = await mountMobileSessionPrApp({
      installedPwa: true,
      projectDirectory: '/repo-mobile-pwa-installed',
      repositoryId: 'repo-installed',
    });

    await act(async () => app.container.querySelector<HTMLButtonElement>('[data-open-chat-link]')?.click());
    await app.until(() => app.surfaceState() === 'changes' && app.panelVisible('overview'), 'chat link opens Overview');
    expect(app.panelVisible('diff')).toBe(false);
    await app.until(() => Boolean(app.buttonByText('Approve')), 'Approve action ready');

    await act(async () => {
      const diffTab = [...app.container.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent?.includes('Changes'));
      diffTab?.click();
    });
    await app.until(() => app.panelVisible('diff'), 'switched to Changes tab');
    await act(async () => app.container.querySelector<HTMLButtonElement>('[data-open-chat-link]')?.click());
    await app.until(() => app.panelVisible('overview'), 're-opening same PR returns to Overview');

    await app.until(() => Boolean(app.buttonByText('Approve')), 'Approve ready after reopen');
    await act(async () => app.buttonByText('Approve')?.click());
    await app.until(() => app.surfaceState() === 'chat', 'Approve returns to chat');
    expect(app.reviewPayloads.at(-1)).toMatchObject({ verdict: 'approve' });
    expect(app.useSessionUIStore.getState().currentSessionId).toBe('session-1');
    await app.settleActions();

    await act(async () => app.container.querySelector<HTMLButtonElement>('button[title="PR #42"]')?.click());
    await app.until(() => app.surfaceState() === 'changes' && app.panelVisible('overview'), 'reference chip opens Overview');
    await app.until(() => Boolean(app.buttonByText('Request changes')), 'Request changes ready');
    await act(async () => app.buttonByText('Request changes')?.click());
    await app.until(() => app.surfaceState() === 'chat', 'Request changes returns to chat');
    expect(app.reviewPayloads.at(-1)).toMatchObject({ verdict: 'request-changes' });
    await app.settleActions();

    await act(async () => app.container.querySelector<HTMLButtonElement>('[data-open-status-pr]')?.click());
    await app.until(() => app.surfaceState() === 'changes' && app.panelVisible('overview'), 'Work Status opens Overview');
    await app.until(() => Boolean(app.buttonByText('Squash and merge')), 'Squash and merge ready');
    await act(async () => app.buttonByText('Squash and merge')?.click());
    await app.until(() => app.surfaceState() === 'chat', 'Squash and merge returns to chat');
    expect(app.mergePayloads.at(-1)).toMatchObject({ method: 'squash' });
    await app.settleActions();

    // Explicit direct PR open without initialTab resets back to Changes even for the same PR.
    await act(async () => {
      app.usePullRequestSelectionStore.getState().requestDiff(app.directory, {
        kind: 'pr',
        number: 42,
        sourceRepo: { owner: 'upstream', repo: 'project' },
      });
      app.container.querySelector<HTMLButtonElement>('[data-open-changes]')?.click();
    });
    await app.until(() => app.surfaceState() === 'changes' && app.panelVisible('diff'), 'direct requestDiff after Overview resets to Changes');
    expect(app.panelVisible('overview')).toBe(false);
  }, 30_000);

  test('opens on Overview in ordinary mobile browser and keeps the detail open after Approve', async () => {
    const app = await mountMobileSessionPrApp({
      installedPwa: false,
      projectDirectory: '/repo-mobile-browser',
      repositoryId: 'repo-browser',
    });

    await act(async () => app.container.querySelector<HTMLButtonElement>('[data-open-chat-link]')?.click());
    await app.until(() => app.surfaceState() === 'changes' && app.panelVisible('overview'), 'browser chat link opens Overview');
    await app.until(() => Boolean(app.buttonByText('Approve')), 'Approve ready in browser mode');
    await act(async () => app.buttonByText('Approve')?.click());
    expect(app.reviewPayloads.at(-1)).toMatchObject({ verdict: 'approve' });
    expect(app.surfaceState()).toBe('changes');
    expect(app.panelVisible('overview')).toBe(true);
    await app.settleActions();
  }, 30_000);

  test('keeps Work Status fallback without fabricating a github.com URL when url is missing or on GHE', async () => {
    const app = await mountMobileSessionPrApp({
      installedPwa: true,
      projectDirectory: '/repo-mobile-ghe',
      repositoryId: 'repo-ghe',
    });

    await act(async () => app.container.querySelector<HTMLButtonElement>('[data-open-status-pr-no-url]')?.click());
    await act(async () => app.container.querySelector<HTMLButtonElement>('[data-open-status-pr-ghe]')?.click());
    await app.flush(4);
    expect(app.directChangeRequests).toEqual([
      { number: 42, owner: 'upstream', repo: 'project' },
      { number: 42, owner: 'upstream', repo: 'project' },
    ]);
    expect(app.externalUrls).toEqual([]);
  }, 30_000);

  test('resolves the worktree binding context so Approve clears return state and returns to chat', async () => {
    const app = await mountMobileSessionPrApp({
      installedPwa: true,
      projectDirectory: '/repo-mobile-wt-root',
      sessionDirectory: '/repo-mobile-wt-root-wt',
      repositoryId: 'repo-wt',
      worktreeBindingRevision: 2,
    });

    await act(async () => {
      app.container.querySelector<HTMLButtonElement>('[data-open-chat-link]')?.click();
    });
    await app.until(() => app.surfaceState() === 'changes' && app.panelVisible('overview'), 'worktree chat link opens Overview');
    const key = app.pullRequestNavigationKey(app.runtimeKey, app.directory);
    expect(app.usePullRequestSelectionStore.getState().changesRepositories.has(app.directory)).toBe(false);
    expect(app.usePullRequestSelectionStore.getState().diffReturnTargets.get(key)?.context.directory).toBe(app.directory);
    expect(app.usePullRequestSelectionStore.getState().diffReturnTargets.get(key)?.context.bindingRevision).toBe(2);

    await app.until(() => Boolean(app.buttonByText('Approve')), 'Approve ready in worktree');
    await act(async () => app.buttonByText('Approve')?.click());
    await app.until(() => app.surfaceState() === 'chat', 'Approve in worktree returns to chat');
    expect(app.usePullRequestSelectionStore.getState().diffReturnTargets.has(key)).toBe(false);
    await app.settleActions();
  }, 30_000);

  test('clears an unconsumed Overview tab request when Changes closes before the review mounts', async () => {
    const app = await mountMobileSessionPrApp({
      installedPwa: true,
      projectDirectory: '/repo-mobile-unconsumed',
      repositoryId: 'repo-unconsumed',
      delayBindingUntilReleased: true,
    });

    await act(async () => {
      app.usePullRequestSelectionStore.getState().requestDiff(
        app.directory,
        { kind: 'pr', number: 42, sourceRepo: { owner: 'upstream', repo: 'project' } },
        {
          workspaceDirectory: app.directory,
          tab: 'project',
          showList: true,
          returnToConversation: true,
          initialTab: 'overview',
          reference: {
            kind: 'pull',
            number: 42,
            title: PUBLISHED_PR.title,
            url: PR_URL,
            body: '',
            bodyTruncated: false,
            createdAt: null,
            updatedAt: null,
            author: null,
            labels: [],
            commentCount: 0,
            sourceRepo: { owner: 'upstream', repo: 'project', source: 'origin' },
            state: 'open',
            draft: false,
            head: PUBLISHED_PR.head,
            base: PUBLISHED_PR.base,
            headSha: HEAD_SHA,
            headRepo: null,
          },
          context: {
            provider: 'github',
            instance: 'github.com',
            accountId: ACCOUNT_ID,
            repositoryId: 'repo-unconsumed',
            bindingRevision: 1,
            primaryRemote: 'origin',
            directory: app.directory,
          },
        },
      );
      app.container.querySelector<HTMLButtonElement>('[data-open-changes]')?.click();
    });
    await app.flush(4);
    expect(app.panelVisible('overview')).toBe(false);
    await act(async () => app.container.querySelector<HTMLButtonElement>('[data-close-changes]')?.click());
    await app.flush(4);
    app.releaseDelayedBinding();
    await act(async () => app.container.querySelector<HTMLButtonElement>('[data-open-changes]')?.click());
    await app.until(() => app.surfaceState() === 'changes' && app.panelVisible('diff'), 'reopened Changes lands on diff');
    expect(app.panelVisible('overview')).toBe(false);
  }, 30_000);
});
