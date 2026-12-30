import React, { act } from 'react';
import { afterEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { OpenCode } from '@opencode/client';
import { SyncProvider } from '@/sync/sync-context';
import { DedicatedMobileAppProvider, type MobileAppActions } from '@/apps/mobileAppContext';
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

const GITHUB: SourceControlIdentity = { provider: 'github', instance: 'github.com' };
const HEAD_SHA = 'c'.repeat(40);
const SYNC_SDK = OpenCode.make({
  baseUrl: 'http://opencode.test',
  fetch: async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://opencode.test');
    if (url.pathname.endsWith('/event')) {
      return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response('[]', { headers: { 'content-type': 'application/json' } });
  },
});

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

const reviewPayloadSchema = z.object({ verdict: z.string().optional() });
const acrossBodySchema = z.object({ contexts: z.array(z.object({ directory: z.string() })).optional() });

async function readVerdict(input: RequestInfo | URL, init?: RequestInit) {
  const req = input instanceof Request ? input.clone() : new Request(new URL(String(input), 'http://localhost'), init);
  const parsed = reviewPayloadSchema.safeParse(await req.json().catch(() => null));
  return parsed.success ? parsed.data.verdict : undefined;
}

type RepoMeta = { owner: string; repo: string; number: number; title: string; repoId: string };

function makePullItem(meta: RepoMeta, provider: 'github' | 'gitea' = 'github', host = 'github.com') {
  return {
    kind: 'pull' as const,
    provider,
    number: meta.number,
    title: meta.title,
    url: `https://${host}/${meta.owner}/${meta.repo}/${provider === 'gitea' ? 'pulls' : 'pull'}/${meta.number}`,
    body: `Body for ${meta.title}`,
    bodyTruncated: false,
    state: 'open' as const,
    draft: false,
    author: { login: 'octocat' },
    labels: [],
    commentCount: 0,
    createdAt: '2026-12-27T08:00:00Z',
    updatedAt: '2026-12-27T08:00:00Z',
    head: `feature/pr-${meta.number}`,
    base: 'main',
    headSha: HEAD_SHA,
    headRepo: null,
    sourceRepo: { owner: meta.owner, repo: meta.repo, source: 'origin' as const },
  };
}

function makeChangeRequest(meta: RepoMeta): ChangeRequest {
  const project: Project = {
    ...GITHUB,
    id: `${meta.owner}/${meta.repo}`,
    owner: meta.owner,
    name: meta.repo,
    url: `https://github.com/${meta.owner}/${meta.repo}`,
  };
  return {
    ...GITHUB,
    id: `${meta.owner}/${meta.repo}#${meta.number}`,
    number: meta.number,
    project,
    title: meta.title,
    url: `https://github.com/${meta.owner}/${meta.repo}/pull/${meta.number}`,
    state: 'open',
    draft: false,
    head: `feature/pr-${meta.number}`,
    base: 'main',
    headSha: HEAD_SHA,
  };
}

async function mountPrListHarness(options: {
  id: string;
  surface: 'desktop-classic' | 'desktop-editor' | 'mobile-web' | 'mobile-native';
  provider?: 'github' | 'gitea';
  showAllProjects?: boolean;
  changeRequestPatch?: boolean;
  installedPwa?: boolean;
  viewportWidth?: number;
}) {
  const provider = options.provider ?? 'github';
  const instance = provider === 'gitea' ? 'gitea.example.com' : 'github.com';
  const accountId = `${instance}#7`;
  const identity: SourceControlIdentity = { provider, instance };
  const user: SourceControlUser = { provider, instance, id: '7', username: 'octocat' };
  const connected: SourceControlAuthStatus = {
    provider,
    instance,
    status: 'connected',
    connected: true,
    user,
    accounts: [{
      id: accountId,
      credentialId: accountId,
      credentialRevision: 1,
      providerUserId: accountId,
      providerUserStatus: 'available',
      user,
      current: true,
      source: 'oauth',
      status: 'valid',
    }],
  };
  const mainDir = `/repo-main-${options.id}`;
  const otherDir = `/repo-other-${options.id}`;
  const mainMeta: RepoMeta = { owner: 'acme', repo: `main-${options.id}`, number: 42, title: 'Main PR 42', repoId: `acme-main-${options.id}` };
  const otherMeta: RepoMeta = { owner: 'other', repo: `side-${options.id}`, number: 77, title: 'Other PR 77', repoId: `other-side-${options.id}` };
  const repoMeta = new Map<string, RepoMeta>([
    [mainDir, mainMeta],
    [otherDir, otherMeta],
  ]);
  const isMobileSurface = options.surface === 'mobile-web' || options.surface === 'mobile-native';
  const url = options.surface === 'mobile-web' ? 'http://localhost/mobile.html' : 'http://localhost/';
  const dom = new Window({ url });
  dom.happyDOM.setWindowSize(isMobileSurface
    ? { width: options.viewportWidth ?? 390, height: 844 }
    : { width: options.viewportWidth ?? 1280, height: 900 });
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
  Object.defineProperty(window, '__OPENCHAMBER_SURFACE__', {
    configurable: true,
    writable: true,
    value: isMobileSurface ? 'mobile' : 'desktop',
  });
  Object.defineProperty(window.navigator, 'standalone', {
    configurable: true,
    writable: true,
    value: Boolean(options.installedPwa),
  });
  Object.defineProperty(window, 'Capacitor', {
    configurable: true,
    writable: true,
    value: options.surface === 'mobile-native' ? { isNativePlatform: () => true } : undefined,
  });

  const originalFetch = globalThis.fetch;
  const pendingReviews: Array<(response: Response) => void> = [];
  const reviewVerdicts: Array<string | undefined> = [];
  const inFlight = new Set<Promise<void>>();
  const track = (input: RequestInfo | URL, promise: Promise<Response>) => {
    const pathname = new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname;
    if (pathname === '/api/session-folders' || pathname === '/api/source-control/github/pr/review') return promise;
    const done = promise.then(() => undefined, () => undefined).finally(() => { inFlight.delete(done); });
    inFlight.add(done);
    return promise;
  };

  const metaForDir = (dir: string | null) => repoMeta.get(dir ?? mainDir) ?? mainMeta;

  const handleFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const reqUrl = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    const dir = reqUrl.searchParams.get('directory');
    const meta = metaForDir(dir);
    const endpoint = { displayUrl: `https://${instance}/${meta.owner}/${meta.repo}`, fingerprint: `${meta.repoId}-origin` };
    if (reqUrl.pathname === '/api/fs/home') return Response.json({ home: '/home/fixture' });
    if (reqUrl.pathname === '/api/fs/git-dirs') return Response.json({ repositories: [] });
    if (reqUrl.pathname === '/api/session-folders') return new Promise<Response>(() => {});
    if (reqUrl.pathname.endsWith('/event')) {
      return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
    }
    switch (reqUrl.pathname) {
      case '/api/git/remotes': return Response.json([]);
      case '/api/git/identities': return Response.json([]);
      case '/api/git/global-identity': return Response.json(null);
      case '/api/git/branch-base': return Response.json({ base: 'main' });
      case '/api/source-control/binding':
        return Response.json({
          status: 'bound',
          revision: 1,
          repository: {
            supported: true,
            repositoryId: meta.repoId,
            configRevision: 'rev',
            bare: false,
            remotes: [{ name: 'origin', fetch: endpoint, push: endpoint }],
          },
          binding: {
            repositoryId: meta.repoId,
            configRevision: 'rev',
            revision: 1,
            state: 'bound',
            providers: [{
              provider,
              instance,
              accountId,
              primaryRemote: 'origin',
              readiness: 'ready',
              endpoint,
            }],
            remotes: [],
            auxiliary: [],
          },
        });
      case `/api/source-control/${provider}/capabilities`:
        return Response.json({
          identity,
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
      case `/api/source-control/${provider}/references`:
        return Response.json({
          connected: true,
          scope: reqUrl.searchParams.get('scope') ?? 'repository',
          repo: { owner: meta.owner, repo: meta.repo, url: endpoint.displayUrl },
          items: [makePullItem(meta, provider, instance)],
          cursor: null,
          hasMore: false,
          total: 1,
        });
      case `/api/source-control/${provider}/references/across`: {
        const parsedBody = init?.body ? acrossBodySchema.safeParse(JSON.parse(String(init.body))) : null;
        const requestedDirs = parsedBody?.success && parsedBody.data.contexts
          ? parsedBody.data.contexts.map((entry) => entry.directory)
          : [mainDir, otherDir];
        const included = requestedDirs.filter((entry) => repoMeta.has(entry));
        return Response.json({
          scope: 'repository',
          items: included.flatMap((entry) => {
            const entryMeta = repoMeta.get(entry);
            return entryMeta ? [{ ...makePullItem(entryMeta, provider, instance), directory: entry }] : [];
          }),
          cursor: null,
          hasMore: false,
          total: included.length,
          repositories: included.flatMap((entry) => {
            const entryMeta = repoMeta.get(entry);
            return entryMeta ? [{
              directory: entry,
              status: 'included',
              repo: {
                owner: entryMeta.owner,
                repo: entryMeta.repo,
                url: `https://${instance}/${entryMeta.owner}/${entryMeta.repo}`,
              },
            }] : [];
          }),
        });
      }
      case `/api/source-control/${provider}/references/detail`: {
        const number = Number(reqUrl.searchParams.get('number') ?? meta.number);
        return Response.json({
          connected: true,
          detail: {
            number,
            body: `Detail body for PR #${number}`,
            comments: [],
            commentTotal: 0,
            pull: {
              reviewDecision: null,
              reviewers: [],
              reviews: [],
              additions: 2,
              deletions: 1,
              changedFiles: 1,
              commits: [],
              commitTotal: 1,
            },
          },
        });
      }
      case `/api/source-control/${provider}/references/status`:
      case `/api/source-control/${provider}/pr/statuses`:
        return Response.json({ connected: true, statuses: [] });
      case `/api/source-control/${provider}/pr/status`:
        return Response.json({
          identity,
          project: {
            ...identity,
            id: `${meta.owner}/${meta.repo}`,
            owner: meta.owner,
            name: meta.repo,
            url: endpoint.displayUrl,
          },
          branch: reqUrl.searchParams.get('branch') ?? '',
          changeRequest: makeChangeRequest(meta),
        } satisfies ChangeRequestStatus);
      case `/api/source-control/${provider}/pulls/list`:
        return Response.json({
          items: [makeChangeRequest(meta)],
          page: 1,
          hasMore: false,
        } satisfies PageResult<ChangeRequest>);
      case '/api/walkthrough/pr-files':
        return Response.json({
          mode: 'files',
          headSha: HEAD_SHA,
          files: [{
            path: `${meta.repo}/changed.ts`,
            status: 'M',
            insertions: 2,
            deletions: 1,
            patch: `diff --git a/${meta.repo}/changed.ts b/${meta.repo}/changed.ts\nindex 1111111..2222222 100644\nBinary files a/${meta.repo}/changed.ts and b/${meta.repo}/changed.ts differ\n`,
          }],
        });
      case `/api/source-control/${provider}/pr/review/state`:
        return Response.json({
          connected: true,
          headSha: HEAD_SHA,
          viewerIsAuthor: false,
          viewerCommentedPaths: [],
          truncated: false,
          threads: [],
          draft: null,
        });
      case `/api/source-control/${provider}/pr/review/pending`:
        return Response.json({ headSha: HEAD_SHA, open: true, ownPull: false, review: null });
      case `/api/source-control/${provider}/pr/review`: {
        reviewVerdicts.push(await readVerdict(input, init));
        return new Promise<Response>((resolve) => { pendingReviews.push(resolve); });
      }
      case `/api/source-control/${provider}/pr/context`:
        return Response.json({
          connected: true,
          pr: {
            ...makeChangeRequest(meta),
            body: `Body for ${meta.title}`,
          },
          comments: [],
          reviewComments: [],
        });
      default:
        return Response.json({});
    }
  };
  globalThis.fetch = Object.assign((input: RequestInfo | URL, init?: RequestInit) => track(input, handleFetch(input, init)), originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
  const { useGitStore } = await import('@/stores/useGitStore');
  const { useProjectsStore } = await import('@/stores/useProjectsStore');
  const { pullRequestNavigationKey, usePullRequestSelectionStore } = await import('@/stores/usePullRequestSelectionStore');
  const { getSourceControlAuthKey, useSourceControlAuthStore } = await import('@/stores/useSourceControlAuthStore');
  const { useUIStore } = await import('@/stores/useUIStore');
  const { readWorkspaceViewState, useWorkspaceViewStateStore, workspaceViewKey } = await import('@/stores/useWorkspaceViewStateStore');
  const { useSourceControlProviderRegistry } = await import('@/lib/source-control/providers/registry');
  const { githubLikeDescriptor } = await import('@/lib/source-control/providers/descriptor.fixture');
  const { useSessionUIStore } = await import('@/sync/session-ui-store');
  const { PullRequestView } = await import('@/components/views/PullRequestView');
  const { getRuntimeKey } = await import('@/lib/runtime-switch');
  const { useEffectiveDirectory } = await import('@/hooks/useEffectiveDirectory');
  await import('@/apps/MobilePullRequestReview');
  const { MobileChangesPane } = await import('@/apps/MobileChangesSurface');

  const previousStores = {
    directory: useDirectoryStore.getState(),
    projects: useProjectsStore.getState(),
    sessionUI: useSessionUIStore.getState(),
    pullRequestSelection: usePullRequestSelectionStore.getState(),
    ui: useUIStore.getState(),
    sourceControlAuth: useSourceControlAuthStore.getState(),
    providers: useSourceControlProviderRegistry.getState(),
    git: useGitStore.getState(),
    workspaceViews: useWorkspaceViewStateStore.getState(),
  };

  useDirectoryStore.setState({ currentDirectory: mainDir, homeDirectory: '/home/fixture' });
  useProjectsStore.setState({
    projects: [
      { id: `proj-main-${options.id}`, path: mainDir, label: 'Main App', addedAt: 1 },
      { id: `proj-other-${options.id}`, path: otherDir, label: 'Side App', addedAt: 2 },
    ],
    activeProjectId: `proj-main-${options.id}`,
  });
  useSessionUIStore.setState({
    currentSessionId: `session-main-${options.id}`,
    currentSessionDirectory: mainDir,
    availableWorktreesByProject: new Map(),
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
  useUIStore.setState({
    isMobile: isMobileSurface,
    workspaceLayout: options.surface === 'desktop-editor' ? 'editor' : 'classic',
    showAllWorkspaceProjects: Boolean(options.showAllProjects),
    contextPanelByDirectory: {},
    contextSurfaceZones: {},
  });
  useSourceControlAuthStore.setState({
    entries: { [getSourceControlAuthKey(identity)]: { status: connected, isLoading: false, hasChecked: true } },
  });
  const baseDescriptor = githubLikeDescriptor();
  const servedProvider = {
    ...baseDescriptor,
    id: provider,
    label: provider === 'gitea' ? 'Gitea' : 'GitHub',
    defaultInstance: instance,
    features: {
      ...baseDescriptor.features,
      reviews: true,
      reviewDrafts: true,
      referenceSearch: provider === 'github',
      referenceDetail: provider === 'github',
      listStatuses: provider === 'github',
      referencesAcross: true,
      changeRequestPatch: options.changeRequestPatch ?? true,
    },
  };
  useSourceControlProviderRegistry.setState({
    ordered: [servedProvider],
    byId: new Map([[servedProvider.id, servedProvider]]),
    status: 'ready',
    holdsList: true,
  });

  const status: GitStatus = {
    current: 'main',
    tracking: null,
    ahead: 0,
    behind: 0,
    files: [],
    isClean: true,
    diffStats: { staged: {}, working: {} },
  };
  const now = Date.now();
  useGitStore.getState().setActiveDirectory(mainDir);
  useGitStore.getState().setActiveDirectory(otherDir);
  const directories = new Map(useGitStore.getState().directories);
  for (const dir of [mainDir, otherDir]) {
    const previous = useGitStore.getState().getDirectoryState(dir);
    if (!previous) continue;
    directories.set(dir, {
      ...previous,
      status,
      isGitRepo: true,
      branches: {
        all: ['main', 'remotes/origin/main'],
        current: 'main',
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

  const baseApis = createWebAPIs();
  const apis = {
    ...baseApis,
    git: {
      ...baseApis.git,
      checkIsGitRepository: async (directory: string) => repoMeta.has(directory),
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let mobileChangesCalls = 0;

  function MobileShellHarness() {
    const [activeTab, setActiveTab] = React.useState<'pr' | 'changes'>('pr');
    const [changesVisited, setChangesVisited] = React.useState(false);
    const activeDirectory = useEffectiveDirectory() ?? mainDir;
    const actions = React.useMemo<MobileAppActions>(() => ({
      openChanges: () => {
        mobileChangesCalls += 1;
        setChangesVisited(true);
        setActiveTab('changes');
      },
      openFiles: () => {},
      openSourceBoard: () => {},
      openWorkspaceTab: (tab) => {
        if (tab === 'pr' || tab === 'changes') {
          if (tab === 'changes') setChangesVisited(true);
          setActiveTab(tab);
        }
      },
      openChangeRequest: () => {
        setChangesVisited(true);
        setActiveTab('changes');
      },
      closeWorkStatusSheet: () => {},
      openPlan: () => {},
      openSharedPage: () => {},
    }), []);
    return (
      <DedicatedMobileAppProvider actions={actions}>
        <div data-mobile-tab={activeTab}>
          <div hidden={activeTab !== 'pr'} data-pr-pane>
            <PullRequestView directory={mainDir} workspaceDirectory={activeDirectory} visible={activeTab === 'pr'} />
          </div>
          {changesVisited ? (
            <div hidden={activeTab !== 'changes'} data-mobile-changes>
              <MobileChangesPane
                rootDirectory={activeDirectory}
                repository={{
                  rootIsGitRepo: true,
                  gitDirectory: activeDirectory,
                  nestedRepos: null,
                  nestedRepoSelection: null,
                  repositoryOptions: null,
                  repositoriesKnown: true,
                  unreadable: null,
                }}
                visible={activeTab === 'changes'}
                onNavigatedToChat={() => setActiveTab('pr')}
              />
            </div>
          ) : null}
        </div>
      </DedicatedMobileAppProvider>
    );
  }

  function DesktopHarness() {
    return (
      <div data-pr-pane>
        <PullRequestView directory={mainDir} workspaceDirectory={mainDir} visible />
      </div>
    );
  }

  await act(async () => {
    root.render(
      <SyncProvider sdk={SYNC_SDK} directory={mainDir}>
        <ThemeSystemProvider>
          <I18nProvider>
            <RuntimeAPIContext.Provider value={apis}>
              {isMobileSurface ? <MobileShellHarness /> : <DesktopHarness />}
            </RuntimeAPIContext.Provider>
          </I18nProvider>
        </ThemeSystemProvider>
      </SyncProvider>,
    );
  });

  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
    useDirectoryStore.setState(previousStores.directory, true);
    useProjectsStore.setState(previousStores.projects, true);
    useSessionUIStore.setState(previousStores.sessionUI, true);
    usePullRequestSelectionStore.setState(previousStores.pullRequestSelection, true);
    useUIStore.setState(previousStores.ui, true);
    useSourceControlAuthStore.setState(previousStores.sourceControlAuth, true);
    useSourceControlProviderRegistry.setState(previousStores.providers, true);
    useGitStore.setState(previousStores.git, true);
    useWorkspaceViewStateStore.setState(previousStores.workspaceViews, true);
    globalThis.fetch = originalFetch;
    await dom.happyDOM.abort();
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  const until = async (predicate: () => boolean, label: string) => {
    for (let i = 0; i < 150 && !predicate(); i += 1) {
      await act(async () => {
        if (inFlight.size > 0) await Promise.race([...inFlight]);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    if (!predicate()) {
      throw new Error(`Timed out waiting for: ${label}`);
    }
  };

  const settleReviews = async () => {
    await act(async () => {
      while (pendingReviews.length > 0) {
        pendingReviews.shift()?.(Response.json({ error: 'fixture error' }, { status: 503 }));
      }
    });
  };

  return {
    container,
    mainDir,
    otherDir,
    sessionId: `session-main-${options.id}`,
    until,
    settleReviews,
    reviewVerdicts,
    getMobileChangesCalls: () => mobileChangesCalls,
    mobileTab: () => container.querySelector('[data-mobile-tab]')?.getAttribute('data-mobile-tab'),
    panelVisible: (panel: 'overview' | 'files' | 'diff') => {
      const node = container.querySelector(`[data-mobile-pr-panel="${panel}"]`);
      return Boolean(node && !node.hasAttribute('hidden'));
    },
    prRowButtonByTitle: (title: string) => [...container.querySelectorAll<HTMLButtonElement>('[data-pr-pane] [role="listitem"] button')]
      .find((button) => button.textContent?.trim() === title) ?? null,
    buttonByAriaLabel: (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`),
    buttonByText: (text: string) => [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((candidate) => candidate.textContent?.trim() === text && !candidate.disabled) ?? null,
    useUIStore,
    useSessionUIStore,
    usePullRequestSelectionStore,
    useWorkspaceViewStateStore,
    readWorkspaceViewState,
    workspaceViewKey,
    pullRequestNavigationKey,
    runtimeKey: getRuntimeKey(),
  };
}

describe('ProjectPullRequestList row click and inline Changes action', () => {
  test('desktop editor opens docked PR review (details + changed files + diff) on row click and Enter', async () => {
    const app = await mountPrListHarness({ id: 'desktop-editor', surface: 'desktop-editor' });
    await app.until(() => Boolean(app.prRowButtonByTitle('Main PR 42')), 'PR row renders');

    expect(app.buttonByAriaLabel('View PR #42 changes')).not.toBeNull();
    expect(app.buttonByAriaLabel('View PR #42 details')).toBeNull();

    await act(async () => app.prRowButtonByTitle('Main PR 42')?.click());
    const diffRequest = app.usePullRequestSelectionStore.getState().diffRequests.get(app.mainDir);
    const returnTarget = app.usePullRequestSelectionStore.getState().diffReturnTargets.get(
      app.pullRequestNavigationKey(app.runtimeKey, app.mainDir),
    );
    expect(diffRequest?.number).toBe(42);
    expect(returnTarget?.tab).toBe('project');
    expect(returnTarget?.showList).toBe(true);
    expect(returnTarget?.initialTab).toBeUndefined();
    expect(app.useUIStore.getState().contextPanelByDirectory[app.mainDir]?.editorDiffTab).toBe('active');

    await act(async () => {
      app.usePullRequestSelectionStore.setState({ diffRequests: new Map(), diffReturnTargets: new Map() });
      app.useUIStore.setState({ contextPanelByDirectory: {} });
      const search = app.container.querySelector<HTMLInputElement>('[data-pr-pane] input');
      search?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(app.usePullRequestSelectionStore.getState().diffRequests.get(app.mainDir)?.number).toBe(42);
    expect(app.useUIStore.getState().contextPanelByDirectory[app.mainDir]?.editorDiffTab).toBe('active');

    await act(async () => {
      app.usePullRequestSelectionStore.setState({ diffRequests: new Map(), diffReturnTargets: new Map() });
      app.useUIStore.setState({ contextPanelByDirectory: {} });
      app.buttonByAriaLabel('View PR #42 changes')?.click();
    });
    const inlineDiffRequest = app.usePullRequestSelectionStore.getState().diffRequests.get(app.mainDir);
    const inlineReturnTarget = app.usePullRequestSelectionStore.getState().diffReturnTargets.get(
      app.pullRequestNavigationKey(app.runtimeKey, app.mainDir),
    );
    expect(inlineDiffRequest?.number).toBe(42);
    expect(inlineReturnTarget?.tab).toBe('project');
    expect(inlineReturnTarget?.showList).toBe(true);
    expect(inlineReturnTarget?.initialTab).toBeUndefined();
    expect(app.useUIStore.getState().contextPanelByDirectory[app.mainDir]?.editorDiffTab).toBe('active');
  }, 30_000);

  test('narrow desktop editor falls back to in-panel PR detail when docked review sidebar is unavailable', async () => {
    const narrow = await mountPrListHarness({ id: 'desktop-editor-narrow', surface: 'desktop-editor', viewportWidth: 720 });
    await narrow.until(() => Boolean(narrow.prRowButtonByTitle('Main PR 42')), 'narrow editor PR row renders');
    await act(async () => narrow.prRowButtonByTitle('Main PR 42')?.click());
    await narrow.until(() => narrow.container.textContent?.includes('Body for Main PR 42') === true && Boolean(narrow.buttonByText('Back to list')), 'narrow editor opens in-panel detail');
    expect(narrow.usePullRequestSelectionStore.getState().diffRequests.size).toBe(0);
  }, 30_000);

  test('desktop editor all-projects mode opens docked PR review on GitHub row clicks with linked return target', async () => {
    const app = await mountPrListHarness({ id: 'desktop-editor-across', surface: 'desktop-editor', showAllProjects: true });
    await app.until(() => Boolean(app.prRowButtonByTitle('Other PR 77')), 'other project PR row renders');

    await act(async () => app.prRowButtonByTitle('Other PR 77')?.click());
    const diffRequest = app.usePullRequestSelectionStore.getState().diffRequests.get(app.otherDir);
    const returnTarget = app.usePullRequestSelectionStore.getState().diffReturnTargets.get(
      app.pullRequestNavigationKey(app.runtimeKey, app.otherDir),
    );
    expect(diffRequest?.number).toBe(77);
    expect(returnTarget?.tab).toBe('linked');
    expect(returnTarget?.showList).toBe(true);
    expect(returnTarget?.initialTab).toBeUndefined();
    expect(app.useUIStore.getState().contextPanelByDirectory[app.mainDir]?.editorDiffTab).toBe('active');
  }, 30_000);

  test('desktop classic opens PR details inside the PR panel on row click and Enter, while inline Changes opens diff with Back to list', async () => {
    const app = await mountPrListHarness({ id: 'desktop-classic', surface: 'desktop-classic' });
    await app.until(() => Boolean(app.prRowButtonByTitle('Main PR 42')), 'classic PR row renders');

    expect(app.buttonByAriaLabel('View PR #42 changes')).not.toBeNull();
    expect(app.buttonByAriaLabel('View PR #42 details')).toBeNull();

    await act(async () => app.prRowButtonByTitle('Main PR 42')?.click());
    await app.until(() => app.container.textContent?.includes('Body for Main PR 42') === true && Boolean(app.buttonByText('Back to list')), 'classic row click opens PR detail');
    expect(app.usePullRequestSelectionStore.getState().diffRequests.size).toBe(0);

    await act(async () => app.buttonByText('Back to list')?.click());
    await app.until(() => Boolean(app.prRowButtonByTitle('Main PR 42')), 'Back returns to classic list');

    const search = app.container.querySelector<HTMLInputElement>('[data-pr-pane] input');
    expect(search).not.toBeNull();
    await act(async () => {
      search?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await app.until(() => app.container.textContent?.includes('Body for Main PR 42') === true && Boolean(app.buttonByText('Back to list')), 'classic Enter opens PR detail');
    expect(app.usePullRequestSelectionStore.getState().diffRequests.size).toBe(0);

    await act(async () => app.buttonByText('Back to list')?.click());
    await app.until(() => Boolean(app.buttonByAriaLabel('View PR #42 changes')), 'Changes button visible after Back');

    await act(async () => app.buttonByAriaLabel('View PR #42 changes')?.click());
    const diffRequest = app.usePullRequestSelectionStore.getState().diffRequests.get(app.mainDir);
    const returnTarget = app.usePullRequestSelectionStore.getState().diffReturnTargets.get(
      app.pullRequestNavigationKey(app.runtimeKey, app.mainDir),
    );
    expect(diffRequest?.number).toBe(42);
    expect(returnTarget?.showList).toBe(true);
    expect(returnTarget?.initialTab).toBeUndefined();
  }, 30_000);

  test('desktop classic all-projects mode opens linked PR detail in the PR panel, while inline Changes opens diff', async () => {
    const app = await mountPrListHarness({ id: 'desktop-classic-across', surface: 'desktop-classic', showAllProjects: true });
    await app.until(() => Boolean(app.prRowButtonByTitle('Other PR 77')), 'classic other project PR row renders');

    await act(async () => app.prRowButtonByTitle('Other PR 77')?.click());
    await app.until(() => app.container.textContent?.includes('Body for Other PR 77') === true && Boolean(app.container.querySelector('[data-linked-pull-request-url]')), 'classic all-projects row opens linked PR detail');
    expect(app.container.querySelector('[data-linked-pull-request-url="https://github.com/other/side-desktop-classic-across/pull/77"]')).not.toBeNull();
    expect(app.usePullRequestSelectionStore.getState().diffRequests.size).toBe(0);

    const backButton = app.container.querySelector<HTMLButtonElement>('[data-linked-pull-request-url] button');
    await act(async () => backButton?.click());
    await app.until(() => Boolean(app.prRowButtonByTitle('Other PR 77')), 'Back from linked PR detail restores grouped list');

    await act(async () => app.buttonByAriaLabel('View PR #77 changes')?.click());
    const diffRequest = app.usePullRequestSelectionStore.getState().diffRequests.get(app.otherDir);
    const returnTarget = app.usePullRequestSelectionStore.getState().diffReturnTargets.get(
      app.pullRequestNavigationKey(app.runtimeKey, app.otherDir),
    );
    expect(diffRequest?.number).toBe(77);
    expect(returnTarget?.tab).toBe('linked');
    expect(returnTarget?.showList).toBe(true);
    expect(returnTarget?.initialTab).toBeUndefined();
  }, 30_000);

  test('hosted mobile web opens MobilePullRequestReview on Overview for row clicks, on Changes for the inline Changes button, and returns to the PR list', async () => {
    const app = await mountPrListHarness({ id: 'mobile-web', surface: 'mobile-web', installedPwa: false });
    await app.until(() => Boolean(app.prRowButtonByTitle('Main PR 42')), 'mobile PR row renders');
    expect(app.buttonByAriaLabel('View PR #42 changes')).not.toBeNull();

    await act(async () => app.prRowButtonByTitle('Main PR 42')?.click());
    await app.until(() => app.mobileTab() === 'changes' && app.panelVisible('overview'), 'row click opens mobile review on Overview');
    expect(app.panelVisible('diff')).toBe(false);
    await app.until(() => app.container.textContent?.includes('Body for Main PR 42') === true, 'PR detail body renders on Overview');

    await act(async () => {
      const diffTab = [...app.container.querySelectorAll<HTMLElement>('[role="tab"]')]
        .find((tab) => tab.textContent?.includes('Changes'));
      diffTab?.click();
    });
    await app.until(() => app.panelVisible('diff'), 'switched to Changes tab');

    await act(async () => app.buttonByAriaLabel('Back to list')?.click());
    await app.until(() => app.mobileTab() === 'pr' && Boolean(app.prRowButtonByTitle('Main PR 42')), 'Back returns to PR list');

    // Clicking the same PR row again returns to Overview rather than staying on Changes.
    await act(async () => app.prRowButtonByTitle('Main PR 42')?.click());
    await app.until(() => app.mobileTab() === 'changes' && app.panelVisible('overview'), 're-tapping PR row opens Overview again');

    await act(async () => app.buttonByAriaLabel('Back to list')?.click());
    await app.until(() => app.mobileTab() === 'pr' && Boolean(app.buttonByAriaLabel('View PR #42 changes')), 'Back returns to PR list before Changes click');

    // Clicking the inline Changes button lands directly on the Changes tab even for the same PR.
    await act(async () => app.buttonByAriaLabel('View PR #42 changes')?.click());
    await app.until(() => app.mobileTab() === 'changes' && app.panelVisible('diff'), 'inline Changes button opens Changes tab');
    expect(app.panelVisible('overview')).toBe(false);

    // Approving from Overview opened via the PR list returns to the PR list.
    await act(async () => app.buttonByAriaLabel('Back to list')?.click());
    await app.until(() => app.mobileTab() === 'pr' && Boolean(app.prRowButtonByTitle('Main PR 42')), 'Back returns to PR list before approve');
    await act(async () => app.prRowButtonByTitle('Main PR 42')?.click());
    await app.until(() => app.mobileTab() === 'changes' && app.panelVisible('overview') && Boolean(app.buttonByText('Approve')), 'Overview ready with Approve');
    await act(async () => app.buttonByText('Approve')?.click());
    await app.until(() => app.mobileTab() === 'pr' && Boolean(app.prRowButtonByTitle('Main PR 42')), 'Approve returns to PR list');
    expect(app.reviewVerdicts).toEqual(['approve']);
    await app.settleReviews();
  }, 30_000);

  test('hosted mobile web all-projects mode opens another project PR on Overview on row click and on Changes on inline button click', async () => {
    const app = await mountPrListHarness({ id: 'mobile-across', surface: 'mobile-web', showAllProjects: true });
    await app.until(() => Boolean(app.prRowButtonByTitle('Other PR 77')), 'mobile all-projects PR row renders');

    await act(async () => app.prRowButtonByTitle('Other PR 77')?.click());
    await app.until(() => app.mobileTab() === 'changes' && app.panelVisible('overview'), 'cross-project row click opens Overview');
    expect(app.panelVisible('diff')).toBe(false);

    await act(async () => app.buttonByAriaLabel('Back to list')?.click());
    await app.until(() => app.mobileTab() === 'pr' && Boolean(app.prRowButtonByTitle('Other PR 77')), 'Back restores original session and PR list');
    expect(app.useSessionUIStore.getState().currentSessionId).toBe(app.sessionId);

    await act(async () => app.buttonByAriaLabel('View PR #77 changes')?.click());
    await app.until(() => app.mobileTab() === 'changes' && app.panelVisible('diff'), 'cross-project inline Changes opens diff tab');
  }, 30_000);

  test('hosted mobile web falls back to in-panel PR detail and hides inline Changes when the provider does not serve diffs', async () => {
    const app = await mountPrListHarness({ id: 'mobile-no-diff', surface: 'mobile-web', changeRequestPatch: false });
    await app.until(() => Boolean(app.prRowButtonByTitle('Main PR 42')), 'PR row renders without diff serving');
    expect(app.buttonByAriaLabel('View PR #42 changes')).toBeNull();

    await act(async () => app.prRowButtonByTitle('Main PR 42')?.click());
    await app.until(() => app.container.textContent?.includes('Body for Main PR 42') === true && Boolean(app.buttonByText('Back to list')), 'row click opens in-panel detail');
    expect(app.mobileTab()).toBe('pr');
    expect(app.getMobileChangesCalls()).toBe(0);
  }, 30_000);

  test('native mobile opens PR details inside the PR panel on row click and opens Changes on inline Changes button click', async () => {
    const app = await mountPrListHarness({ id: 'mobile-native', surface: 'mobile-native' });
    await app.until(() => Boolean(app.prRowButtonByTitle('Main PR 42')), 'native mobile PR row renders');
    expect(app.buttonByAriaLabel('View PR #42 changes')).not.toBeNull();

    await act(async () => app.prRowButtonByTitle('Main PR 42')?.click());
    await app.until(() => app.container.textContent?.includes('Body for Main PR 42') === true && Boolean(app.buttonByText('Back to list')), 'native row click opens PR detail in panel');
    expect(app.mobileTab()).toBe('pr');
    expect(app.getMobileChangesCalls()).toBe(0);

    await act(async () => app.buttonByText('Back to list')?.click());
    await app.until(() => Boolean(app.buttonByAriaLabel('View PR #42 changes')), 'Back returns to native PR list');

    await act(async () => app.buttonByAriaLabel('View PR #42 changes')?.click());
    expect(app.getMobileChangesCalls()).toBe(1);
    expect(app.mobileTab()).toBe('changes');
    await app.until(() => app.container.textContent?.includes('changed.ts') === true, 'native Changes renders PR file');
    expect(app.container.querySelector('[data-mobile-pr-review]')).toBeNull();
    expect(app.buttonByAriaLabel('Back to list')).not.toBeNull();
    expect(app.buttonByAriaLabel('View PR #42 details')).not.toBeNull();

    await act(async () => app.buttonByAriaLabel('View PR #42 details')?.click());
    await app.until(() => app.mobileTab() === 'pr' && app.container.textContent?.includes('Body for Main PR 42') === true, 'native Changes details action opens PR detail');
  }, 30_000);

  test('all-projects Gitea PRs open in-panel without persisting a cross-project selectionUrl, and returning from Changes reopens the exact PR detail', async () => {
    const app = await mountPrListHarness({ id: 'gitea-across', surface: 'desktop-editor', provider: 'gitea', showAllProjects: true });
    await app.until(() => Boolean(app.prRowButtonByTitle('Other PR 77')), 'Gitea all-projects PR row renders');

    await act(async () => app.prRowButtonByTitle('Other PR 77')?.click());
    await app.until(() => app.container.textContent?.includes('Body for Other PR 77') === true && Boolean(app.buttonByText('Back to list')), 'Gitea all-projects row opens in-panel PR detail');
    expect(app.container.querySelector('[data-linked-pull-request-url]')).toBeNull();
    const allProjectsOwner = app.workspaceViewKey(app.runtimeKey, app.mainDir, 'all-projects');
    expect(allProjectsOwner).toBeTruthy();
    if (allProjectsOwner) {
      expect(app.readWorkspaceViewState(app.useWorkspaceViewStateStore.getState(), 'pullRequest', allProjectsOwner).selectedUrl).toBeNull();
    }

    // Open Changes from inside the Gitea detail, then return to that PR detail.
    await act(async () => app.buttonByText('Changes')?.click());
    const detailReturnKey = app.pullRequestNavigationKey(app.runtimeKey, app.otherDir);
    const detailTarget = app.usePullRequestSelectionStore.getState().diffReturnTargets.get(detailReturnKey);
    expect(detailTarget?.tab).toBe('project');
    expect(detailTarget?.showList).toBeUndefined();
    expect(detailTarget?.context.directory).toBe(app.otherDir);

    await act(async () => app.buttonByText('Back to list')?.click());
    await app.until(() => Boolean(app.prRowButtonByTitle('Other PR 77')), 'Back returns to Gitea list');

    await act(async () => {
      if (detailTarget) app.usePullRequestSelectionStore.getState().requestReturn(detailTarget, 'origin');
    });
    await app.until(() => app.container.textContent?.includes('Body for Other PR 77') === true && Boolean(app.buttonByText('Back to list')), 'Back to PR reopens Gitea detail');

    // Return to list, open Changes from the inline button, and jump to details from Changes.
    await act(async () => app.buttonByText('Back to list')?.click());
    await app.until(() => Boolean(app.buttonByAriaLabel('View PR #77 changes')), 'Gitea inline Changes button visible');
    await act(async () => app.buttonByAriaLabel('View PR #77 changes')?.click());
    const listTarget = app.usePullRequestSelectionStore.getState().diffReturnTargets.get(detailReturnKey);
    expect(listTarget?.tab).toBe('project');
    expect(listTarget?.showList).toBe(true);
    expect(listTarget?.context.directory).toBe(app.otherDir);

    await act(async () => {
      if (listTarget) app.usePullRequestSelectionStore.getState().requestReturn(listTarget, 'details');
    });
    await app.until(() => app.container.textContent?.includes('Body for Other PR 77') === true && Boolean(app.buttonByText('Back to list')), 'View details from Gitea Changes reopens in-panel detail');
    expect(app.container.querySelector('[data-linked-pull-request-url]')).toBeNull();

    // A queued return that arrives before across-project scope discovery settles must wait instead of dropping.
    await act(async () => app.buttonByText('Back to list')?.click());
    await app.until(() => Boolean(app.buttonByAriaLabel('View PR #77 changes')), 'Back returns before fresh-mount return test');
    await act(async () => app.buttonByAriaLabel('View PR #77 changes')?.click());
    const remountTarget = app.usePullRequestSelectionStore.getState().diffReturnTargets.get(detailReturnKey);
    expect(remountTarget).toBeDefined();
    await act(async () => {
      app.useUIStore.setState({ showAllWorkspaceProjects: false });
    });
    await act(async () => {
      if (remountTarget) app.usePullRequestSelectionStore.getState().requestReturn(remountTarget, 'details');
      app.useUIStore.setState({ showAllWorkspaceProjects: true });
    });
    await app.until(() => app.container.textContent?.includes('Body for Other PR 77') === true && Boolean(app.buttonByText('Back to list')), 'return waits for across scope discovery');
  }, 30_000);
});
