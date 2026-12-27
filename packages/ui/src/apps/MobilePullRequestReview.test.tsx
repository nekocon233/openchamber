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
import { DedicatedMobileAppProvider } from './mobileAppContext';
import { MOBILE_PR_REVIEW_PREFS_STORAGE_KEY } from './mobilePrReviewPrefs';

const ACCOUNT_ID = 'github.com#7';
const ENDPOINT = { displayUrl: 'https://github.com/fork/project', fingerprint: 'origin-fetch' };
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
const HEAD_SHA = 'a'.repeat(40);
const PUBLISHED_PR: ChangeRequest = {
  ...GITHUB,
  id: 'upstream/project#42',
  number: 42,
  project: UPSTREAM,
  title: 'Mobile PWA PR review refresh',
  url: 'https://github.com/upstream/project/pull/42',
  state: 'open',
  draft: false,
  head: 'feature/mobile-pr',
  base: 'main',
  headSha: HEAD_SHA,
};

const SYNC_SDK = OpenCode.make({
  baseUrl: 'http://opencode.test',
  fetch: async () => new Response('[]', { headers: { 'content-type': 'application/json' } }),
});

const PR_FILES = [
  {
    path: 'alpha.md',
    status: 'M',
    insertions: 2,
    deletions: 1,
    patch: 'diff --git a/alpha.md b/alpha.md\nindex 1111111..2222222 100644\nBinary files a/alpha.md and b/alpha.md differ\n',
  },
  {
    path: 'packages/ui/src/a.ts',
    previousPath: 'packages/ui/src/legacy-a.ts',
    status: 'R',
    insertions: 8,
    deletions: 3,
    patch: 'diff --git a/packages/ui/src/legacy-a.ts b/packages/ui/src/a.ts\nindex 1111111..2222222 100644\nBinary files a/packages/ui/src/legacy-a.ts and b/packages/ui/src/a.ts differ\n',
  },
  {
    path: 'packages/web/c.ts',
    status: 'A',
    insertions: 5,
    deletions: 0,
    patch: 'diff --git a/packages/web/c.ts b/packages/web/c.ts\nindex 1111111..2222222 100644\nBinary files a/packages/web/c.ts and b/packages/web/c.ts differ\n',
  },
];

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function mountMobilePwaPrReview() {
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
    HTMLInputElement: dom.HTMLInputElement,
    Node: dom.Node,
    customElements: dom.customElements,
    CSSStyleSheet: dom.CSSStyleSheet,
    Event: dom.Event,
    CustomEvent: dom.CustomEvent,
    KeyboardEvent: dom.KeyboardEvent,
    MouseEvent: dom.MouseEvent,
    MutationObserver: dom.MutationObserver,
    ResizeObserver: dom.ResizeObserver,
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

  const originalFetch = globalThis.fetch;
  let prFilesRequests = 0;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname === '/api/fs/home' || url.pathname === '/api/session-folders') return new Promise<Response>(() => {});
    switch (url.pathname) {
      case '/api/git/remotes': return Response.json([]);
      case '/api/git/identities': return Response.json([]);
      case '/api/git/global-identity': return Response.json(null);
      case '/api/git/branch-base': return Response.json({ base: 'main' });
      case '/api/source-control/binding': return Response.json({
        status: 'bound',
        revision: 1,
        repository: {
          supported: true,
          repositoryId: 'repo',
          configRevision: 'rev',
          bare: false,
          remotes: [{ name: 'origin', fetch: ENDPOINT, push: ENDPOINT }],
        },
        binding: {
          repositoryId: 'repo',
          configRevision: 'rev',
          revision: 1,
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
      case '/api/source-control/github/pr/status': return Response.json({
        identity: GITHUB,
        project: UPSTREAM,
        branch: url.searchParams.get('branch') ?? '',
        changeRequest: PUBLISHED_PR,
      } satisfies ChangeRequestStatus);
      case '/api/source-control/github/pulls/list':
        return Response.json({ items: [PUBLISHED_PR], page: 1, hasMore: false } satisfies PageResult<ChangeRequest>);
      case '/api/walkthrough/pr-files':
        prFilesRequests += 1;
        return Response.json({ mode: 'files', headSha: HEAD_SHA, files: PR_FILES });
      case '/api/source-control/github/pr/review/state':
        return Response.json({
          connected: true,
          headSha: HEAD_SHA,
          viewerIsAuthor: false,
          viewerCommentedPaths: ['packages/ui/src/legacy-a.ts'],
          truncated: false,
          threads: [{
            id: 'thread-1',
            path: 'packages/web/c.ts',
            line: 2,
            startLine: null,
            side: 'new',
            resolved: false,
            outdated: false,
            canReply: true,
            canResolve: true,
            comments: [{
              id: 'c1',
              body: 'Check edge case',
              url: 'https://github.com/upstream/project/pull/42#discussion_r1',
              author: { login: 'reviewer' },
              createdAt: '2026-12-18T10:00:00Z',
            }],
          }],
          draft: null,
        });
      case '/api/source-control/github/references':
        return Response.json({
          connected: true,
          repo: { owner: 'upstream', repo: 'project', url: 'https://github.com/upstream/project' },
          items: [{
            kind: 'pull',
            number: 42,
            title: PUBLISHED_PR.title,
            url: PUBLISHED_PR.url,
            body: 'Detailed summary of the mobile PR review refresh.',
            bodyTruncated: false,
            state: 'open',
            draft: false,
            author: { login: 'octocat' },
            labels: [],
            commentCount: 0,
            createdAt: '2026-12-18T09:00:00Z',
            updatedAt: '2026-12-18T10:00:00Z',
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
            body: 'Detailed summary of the mobile PR review refresh.',
            comments: [],
            commentTotal: 0,
            pull: {
              reviewDecision: null,
              reviewers: [],
              reviews: [],
              additions: 15,
              deletions: 4,
              changedFiles: 3,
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
  }, originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { createWebAPIs } = await import('../../../web/src/api/index');
  const { useGitStore } = await import('@/stores/useGitStore');
  const { useUIStore } = await import('@/stores/useUIStore');
  const { useReviewedFilesStore } = await import('@/stores/useReviewedFilesStore');
  const { useDiffFileFilterStore } = await import('@/stores/useDiffFileFilterStore');
  const { getSourceControlAuthKey, useSourceControlAuthStore } = await import('@/stores/useSourceControlAuthStore');
  const { useSourceControlProviderRegistry } = await import('@/lib/source-control/providers/registry');
  const { githubLikeDescriptor } = await import('@/lib/source-control/providers/descriptor.fixture');
  const { MobileChangesPane } = await import('./MobileChangesSurface');

  useReviewedFilesStore.setState({ scopes: {} });
  useDiffFileFilterStore.setState({ excludedByProject: {} });
  useUIStore.setState({ diffWrapLines: false });
  useSourceControlAuthStore.setState({
    entries: { [getSourceControlAuthKey(GITHUB)]: { status: CONNECTED, isLoading: false, hasChecked: true } },
  });
  const baseGitHub = githubLikeDescriptor();
  const servedGitHub = {
    ...baseGitHub,
    features: {
      ...baseGitHub.features,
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

  const directory = '/repo-mobile-pr';
  const status: GitStatus = {
    current: 'feature/mobile-pr',
    tracking: null,
    ahead: 0,
    behind: 0,
    files: [],
    isClean: true,
    diffStats: { staged: {}, working: {} },
  };
  useGitStore.getState().setActiveDirectory(directory);
  const previous = useGitStore.getState().getDirectoryState(directory);
  if (!previous) throw new Error('Missing directory state');
  const now = Date.now();
  const directories = new Map(useGitStore.getState().directories);
  directories.set(directory, {
    ...previous,
    status,
    isGitRepo: true,
    branches: {
      all: ['feature/mobile-pr', 'main', 'remotes/origin/main'],
      current: 'feature/mobile-pr',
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
  useGitStore.setState({ directories });

  const apis = createWebAPIs();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  const render = () => act(async () => {
    root.render(
      <SyncProvider sdk={SYNC_SDK} directory={directory}>
        <I18nProvider>
          <RuntimeAPIContext.Provider value={apis}>
            <DedicatedMobileAppProvider actions={{
              openChanges: () => {},
              openFiles: () => {},
              openSourceBoard: () => {},
              openWorkspaceTab: () => {},
              openChangeRequest: () => {},
              closeWorkStatusSheet: () => {},
              openPlan: () => {},
              openSharedPage: () => {},
            }}>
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
                visible
              />
            </DedicatedMobileAppProvider>
          </RuntimeAPIContext.Provider>
        </I18nProvider>
      </SyncProvider>,
    );
  });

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

  const flush = async (rounds = 6) => {
    for (let i = 0; i < rounds; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
  };

  const click = async (element: HTMLElement | null | undefined, description: string) => {
    if (!element) throw new Error(`Missing ${description}`);
    await act(async () => {
      element.click();
    });
    await flush(2);
  };

  await render();
  await flush();
  await click(container.querySelector<HTMLElement>('[aria-label="Select change mode"]'), 'mode trigger');
  const prOption = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find((node) => node.textContent === 'Pull Requests');
  await click(prOption, 'Pull Requests option');
  for (let tick = 0; tick < 100 && !container.querySelector('[data-mobile-pr-review]'); tick += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  }

  return {
    container,
    directory,
    render,
    flush,
    click,
    useUIStore,
    prFilesRequests: () => prFilesRequests,
  };
}

describe('Mobile PWA pull request review', () => {
  test('uses single-row header, 3 full-height tabs, tree-order file stepping, bottom file sheet, and device-local prefs', async () => {
    const view = await mountMobilePwaPrReview();
    const { container, click, flush, useUIStore } = view;

    expect(container.querySelector('[data-mobile-pr-review]')).not.toBeNull();
    // Single-row PR header must never wrap and keeps secondary controls in More menu.
    const topHeader = container.querySelector('header');
    expect(topHeader?.className).toContain('flex-nowrap');
    expect(topHeader?.className).not.toContain('flex-wrap');
    expect(container.querySelector('[data-mobile-pr-more]')).not.toBeNull();

    // Default tab is Changes, opening the first file in tree order (packages/ui/src/a.ts before alpha.md).
    expect(container.querySelector('[data-mobile-pr-panel="diff"]')?.hasAttribute('hidden')).toBe(false);
    expect(container.querySelector('[data-mobile-pr-panel="files"]')?.hasAttribute('hidden')).toBe(true);
    expect(container.querySelector('[data-mobile-pr-panel="overview"]')?.hasAttribute('hidden')).toBe(true);
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('a.ts');

    const navBar = container.querySelector('[data-mobile-pr-diff-nav]');
    expect(navBar?.textContent).toContain('1/3');
    expect(navBar?.textContent).toContain('a.ts');

    // Step Next -> packages/web/c.ts (2/3) -> alpha.md (3/3), then Previous -> packages/web/c.ts.
    await click(navBar?.querySelector<HTMLElement>('[aria-label="Next file"]'), 'next file button');
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('c.ts');
    expect(container.querySelector('[data-mobile-pr-diff-nav]')?.textContent).toContain('2/3');

    await click(container.querySelector<HTMLElement>('[data-mobile-pr-diff-nav] [aria-label="Next file"]'), 'next file button 2');
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('alpha.md');
    expect(container.querySelector('[data-mobile-pr-diff-nav]')?.textContent).toContain('3/3');

    await click(container.querySelector<HTMLElement>('[data-mobile-pr-diff-nav] [aria-label="Previous file"]'), 'previous file button');
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('c.ts');

    // Open the bottom file sheet from the Changes nav bar, pick alpha.md, and verify sheet auto-closes.
    await click(container.querySelector<HTMLElement>('[data-mobile-pr-diff-nav] [aria-haspopup="dialog"]'), 'file sheet trigger');
    const sheetFiles = document.querySelector<HTMLElement>('[data-mobile-pr-files="sheet"]');
    expect(sheetFiles).not.toBeNull();
    const sheetAlpha = [...(sheetFiles?.querySelectorAll<HTMLElement>('button') ?? [])]
      .find((button) => button.textContent?.includes('alpha.md'));
    await click(sheetAlpha, 'alpha.md in sheet');
    expect(document.querySelector('[data-mobile-pr-files="sheet"]')).toBeNull();
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('alpha.md');

    // Wrap lines toggle in diff header persists device-locally without altering synced desktop diffWrapLines.
    const wrapButton = container.querySelector<HTMLElement>('[data-mobile-pr-panel="diff"] [aria-label="Disable line wrap"]');
    expect(wrapButton?.getAttribute('aria-pressed')).toBe('true');
    await click(wrapButton, 'wrap toggle');
    expect(container.querySelector<HTMLElement>('[data-mobile-pr-panel="diff"] [aria-label="Enable line wrap"]')?.getAttribute('aria-pressed')).toBe('false');
    expect(JSON.parse(window.localStorage.getItem(MOBILE_PR_REVIEW_PREFS_STORAGE_KEY) ?? '{}').wrapLines).toBe(false);
    expect(useUIStore.getState().diffWrapLines).toBe(false);

    // Switch to Files tab: verify progress, viewer comment mark, collapse/expand all, search, and in-place reviewed toggle.
    const filesTab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent?.includes('Files'));
    await click(filesTab, 'Files tab');
    expect(container.querySelector('[data-mobile-pr-panel="files"]')?.hasAttribute('hidden')).toBe(false);
    const filesPanel = container.querySelector<HTMLElement>('[data-mobile-pr-files="tab"]');
    expect(filesPanel?.querySelector('[data-mobile-pr-reviewed-progress]')?.textContent).toBe('0/3 reviewed');
    expect(filesPanel?.querySelector('[aria-label="Your review comments"]')).not.toBeNull();
    expect(filesPanel?.querySelector('[aria-label="1 open comment"]')).not.toBeNull();

    // Toggling reviewed on a file row updates progress WITHOUT switching away from the Files tab.
    const firstMarkReviewed = filesPanel?.querySelector<HTMLElement>('[aria-label="Mark as reviewed"]');
    await click(firstMarkReviewed, 'inline row mark reviewed');
    expect(container.querySelector('[data-mobile-pr-panel="files"]')?.hasAttribute('hidden')).toBe(false);
    expect(filesPanel?.querySelector('[data-mobile-pr-reviewed-progress]')?.textContent).toBe('1/3 reviewed');

    // Collapse all directories hides nested files; Expand all restores them.
    await click(filesPanel?.querySelector<HTMLElement>('[aria-label="Collapse all"]'), 'collapse all');
    expect(filesPanel?.querySelector('[title*="packages/ui/src/a.ts"]')).toBeNull();
    await click(filesPanel?.querySelector<HTMLElement>('[aria-label="Expand all"]'), 'expand all');
    expect(filesPanel?.querySelector('[title*="packages/ui/src/a.ts"]')).not.toBeNull();

    // Search filters by previous rename path and flattens results; unmatched query shows empty copy.
    const searchInput = filesPanel?.querySelector<HTMLInputElement>('input[aria-label="Search files"]');
    if (!searchInput) throw new Error('Missing file search input');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      setter?.call(searchInput, 'legacy-a');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush(2);
    expect(filesPanel?.textContent).toContain('a.ts');
    expect(filesPanel?.textContent).not.toContain('alpha.md');
    await click(filesPanel?.querySelector<HTMLElement>('[aria-label="Clear search"]'), 'clear search');
    expect(filesPanel?.textContent).toContain('alpha.md');

    // Switch tree -> flat mode persists device-locally.
    await click(filesPanel?.querySelector<HTMLElement>('[aria-label="List view"]'), 'switch to list view');
    expect(JSON.parse(window.localStorage.getItem(MOBILE_PR_REVIEW_PREFS_STORAGE_KEY) ?? '{}').listMode).toBe('flat');

    // Clicking a file in Files tab selects it and switches to Changes tab.
    const flatC = [...(filesPanel?.querySelectorAll<HTMLElement>('button') ?? [])]
      .find((button) => button.textContent?.includes('c.ts') && button.getAttribute('aria-label') !== 'Mark as reviewed');
    await click(flatC, 'c.ts in Files tab');
    expect(container.querySelector('[data-mobile-pr-panel="diff"]')?.hasAttribute('hidden')).toBe(false);
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('c.ts');

    // Marking reviewed from Diff bottom bar advances to next unreviewed file in flat order (alpha.md -> a.ts -> c.ts).
    await click(container.querySelector<HTMLElement>('[data-mobile-pr-diff-nav] [aria-label="Previous file"]'), 'prev to a.ts');
    await click(container.querySelector<HTMLElement>('[data-mobile-pr-diff-nav] [aria-label="Previous file"]'), 'prev to alpha.md');
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('alpha.md');
    await click(container.querySelector<HTMLElement>('[data-mobile-pr-diff-nav] [aria-label="Mark as reviewed"]'), 'mark alpha.md reviewed');
    // a.ts was already marked reviewed above, so auto-advance skips a.ts and lands on c.ts!
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('c.ts');

    // Switch to Overview tab renders PR details without losing diff selection.
    const overviewTab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent?.includes('Overview'));
    await click(overviewTab, 'Overview tab');
    await flush(4);
    expect(container.querySelector('[data-mobile-pr-panel="overview"]')?.hasAttribute('hidden')).toBe(false);
    expect(container.querySelector('[data-mobile-pr-panel="overview"]')?.textContent).toContain('Mobile PWA PR review refresh');

    // More menu exposes Refresh, Wrap lines, Unreviewed files only, and file type filter options.
    await click(container.querySelector<HTMLElement>('[data-mobile-pr-more]'), 'More menu');
    const menuItems = [...document.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]')];
    const menuText = menuItems.map((item) => item.textContent ?? '').join(' | ');
    expect(menuText).toContain('Wrap lines');
    expect(menuText).toContain('Unreviewed files only');
    expect(menuText).toContain('.ts');
    const beforeRefresh = view.prFilesRequests();
    const refreshItem = menuItems.find((item) => item.textContent?.includes('Refresh'));
    await click(refreshItem, 'Refresh menu item');
    expect(view.prFilesRequests()).toBeGreaterThan(beforeRefresh);

    // Comment jump while on Overview tab with Unreviewed-only enabled clears the filter if needed and jumps straight to Changes tab.
    const filesTabAgain = [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent?.includes('Files'));
    await click(filesTabAgain, 'Files tab again');
    const unreviewedBtn = container.querySelector<HTMLElement>('[data-mobile-pr-files="tab"] [aria-label="Unreviewed files only"]');
    await click(unreviewedBtn, 'Unreviewed only toggle');
    await click(overviewTab, 'Overview tab before comment jump');
    expect(container.querySelector('[data-mobile-pr-panel="overview"]')?.hasAttribute('hidden')).toBe(false);

    const { getRuntimeKey } = await import('@/lib/runtime-switch');
    await act(async () => {
      useUIStore.getState().setPendingCommentLocation({
        runtimeKey: getRuntimeKey(),
        directory: view.directory,
        filePath: 'alpha.md',
        line: 1,
        side: 'additions',
        origin: {
          kind: 'change-request',
          number: 42,
          repository: 'upstream/project',
          provider: 'github',
          revision: HEAD_SHA,
          directory: view.directory,
        },
      });
    });
    await flush(6);
    expect(container.querySelector('[data-mobile-pr-panel="diff"]')?.hasAttribute('hidden')).toBe(false);
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('alpha.md');
    // Jumping to a reviewed file permanently clears Unreviewed-only so target completion never snaps away.
    expect(container.querySelector('[data-mobile-pr-files="tab"] [aria-label="Unreviewed files only"]')?.getAttribute('aria-pressed')).toBe('false');

    // Whole-file comment jump (line: null) while Unreviewed-only is enabled and the file sheet is open
    // closes the sheet, clears Unreviewed-only, and opens the reviewed target file cleanly.
    await click(filesTabAgain, 'Files tab for whole-file jump setup');
    const filesScroller = container.querySelector<HTMLElement>('[data-mobile-pr-files="tab"] ul')?.parentElement;
    if (filesScroller) {
      filesScroller.scrollTop = 180;
      filesScroller.dispatchEvent(new Event('scroll'));
    }
    await click(container.querySelector<HTMLElement>('[data-mobile-pr-files="tab"] [aria-label="Unreviewed files only"]'), 're-enable Unreviewed only');
    expect(container.querySelector('[data-mobile-pr-files="tab"] [aria-label="Unreviewed files only"]')?.getAttribute('aria-pressed')).toBe('true');
    const diffTab = [...container.querySelectorAll<HTMLElement>('[role="tab"]')]
      .find((tab) => tab.textContent?.includes('Changes'));
    await click(diffTab, 'Changes tab to open sheet');
    await click(container.querySelector<HTMLElement>('[data-mobile-pr-diff-nav] [aria-haspopup="dialog"]'), 'open file sheet before whole-file jump');
    expect(document.querySelector('[data-mobile-pr-files="sheet"]')).not.toBeNull();

    await act(async () => {
      useUIStore.getState().setPendingCommentLocation({
        runtimeKey: getRuntimeKey(),
        directory: view.directory,
        filePath: 'packages/ui/src/a.ts',
        line: null,
        side: 'additions',
        origin: {
          kind: 'change-request',
          number: 42,
          repository: 'upstream/project',
          provider: 'github',
          revision: HEAD_SHA,
          directory: view.directory,
        },
      });
    });
    await flush(6);
    expect(document.querySelector('[data-mobile-pr-files="sheet"]')).toBeNull();
    expect(container.querySelector('[data-mobile-pr-panel="diff"]')?.hasAttribute('hidden')).toBe(false);
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('a.ts');
    expect(container.querySelector('[data-mobile-pr-files="tab"] [aria-label="Unreviewed files only"]')?.getAttribute('aria-pressed')).toBe('false');

    // Whole-file comment jump from Overview tab also switches to Changes tab and stays there.
    await click(overviewTab, 'Overview tab before whole-file jump');
    expect(container.querySelector('[data-mobile-pr-panel="overview"]')?.hasAttribute('hidden')).toBe(false);
    await act(async () => {
      useUIStore.getState().setPendingCommentLocation({
        runtimeKey: getRuntimeKey(),
        directory: view.directory,
        filePath: 'alpha.md',
        line: null,
        side: 'additions',
        origin: {
          kind: 'change-request',
          number: 42,
          repository: 'upstream/project',
          provider: 'github',
          revision: HEAD_SHA,
          directory: view.directory,
        },
      });
    });
    await flush(6);
    expect(container.querySelector('[data-mobile-pr-panel="diff"]')?.hasAttribute('hidden')).toBe(false);
    expect(container.querySelector('[data-mobile-pr-panel="diff"] h2')?.textContent).toBe('alpha.md');

    // Files tab keeps its scroll memory while route switches between comparison files.
    await click(filesTabAgain, 'Files tab scroll memory check');
    expect(filesScroller?.scrollTop).toBe(180);
  }, 30_000);
});
