import React, { act } from 'react';
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { githubLikeDescriptor, gitlabLikeDescriptor } from '@/lib/source-control/providers/descriptor.fixture';
import type { SourceControlAuthStatus } from '@/lib/source-control/types';

const ACCOUNT_ID = 'github.com#7';
const ENDPOINT = { displayUrl: 'https://github.com/acme/app', fingerprint: 'origin-fetch' };
const USER = { provider: 'github' as const, instance: 'github.com', id: '7', username: 'octocat' };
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
    providerUserId: 'github.com#7',
    providerUserStatus: 'available',
    user: USER,
    current: true,
    source: 'oauth',
    status: 'valid',
  }],
};

const PROJECT = {
  provider: 'github' as const,
  instance: 'github.com',
  id: 'acme/app',
  owner: 'acme',
  name: 'app',
  url: 'https://github.com/acme/app',
};

const makeRun = (id: string, status: string, conclusion: string | null, branch = 'main') => ({
  provider: 'github' as const,
  instance: 'github.com',
  id,
  runNumber: Number(id),
  runAttempt: 1,
  project: PROJECT,
  workflowName: 'CI',
  title: `Commit for ${id}`,
  commitMessage: `Commit for ${id}`,
  status,
  conclusion,
  event: 'push',
  headBranch: branch,
  headSha: 'a'.repeat(40),
  url: `https://github.com/acme/app/actions/runs/${id}`,
  actor: USER,
  startedAt: '2026-11-10T10:00:00Z',
  completedAt: status === 'completed' ? '2026-11-10T10:02:00Z' : undefined,
  pullRequests: [{ number: 12, url: 'https://github.com/acme/app/pull/12' }],
  jobSummary: {
    state: conclusion === 'failure' ? 'failure' as const : status !== 'completed' ? 'pending' as const : 'success' as const,
    total: 3,
    success: status !== 'completed' ? 1 : conclusion === 'failure' ? 2 : 3,
    failure: conclusion === 'failure' ? 1 : 0,
    pending: status !== 'completed' ? 2 : 0,
  },
});

const dom = new Window({ url: 'http://localhost' });
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
for (const [name, value] of Object.entries({
  window: dom,
  document: dom.document,
  navigator: dom.navigator,
  location: dom.location,
  localStorage: dom.localStorage,
  sessionStorage: dom.sessionStorage,
  Element: dom.Element,
  HTMLElement: dom.HTMLElement,
  HTMLInputElement: dom.HTMLInputElement,
  HTMLButtonElement: dom.HTMLButtonElement,
  HTMLDivElement: dom.HTMLDivElement,
  Node: dom.Node,
  Event: dom.Event,
  CustomEvent: dom.CustomEvent,
  KeyboardEvent: dom.KeyboardEvent,
  MouseEvent: dom.MouseEvent,
  PointerEvent: dom.PointerEvent,
  MutationObserver: dom.MutationObserver,
  ResizeObserver: dom.ResizeObserver,
  getComputedStyle: dom.getComputedStyle.bind(dom),
  requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
  cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  savedGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

const originalFetch = globalThis.fetch;

beforeAll(async () => {
  const { useSourceControlProviderRegistry } = await import('@/lib/source-control/providers/registry');
  await useSourceControlProviderRegistry.getState().refresh({
    providers: async () => [githubLikeDescriptor(), gitlabLikeDescriptor()],
  });
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await dom.happyDOM.close();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

test('ProjectCiList queries CI runs, opens detail, views logs, attaches failed checks, and handles requestCiRun', async () => {
  const requests: URL[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    requests.push(url);
    if (url.pathname === '/api/source-control/binding') {
      return Response.json({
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
    }
    if (url.pathname === '/api/source-control/github/ci/runs') {
      const status = url.searchParams.get('status');
      const items = status === 'failure'
        ? [makeRun('42', 'completed', 'failure')]
        : [makeRun('43', 'in_progress', null), makeRun('42', 'completed', 'failure')];
      return Response.json({ project: PROJECT, items, page: 1, hasMore: false });
    }
    if (url.pathname === '/api/source-control/github/ci/run') {
      const runId = url.searchParams.get('runId') ?? '42';
      return Response.json({
        identity: { provider: 'github', instance: 'github.com' },
        project: PROJECT,
        run: makeRun(runId, 'completed', 'failure'),
        ci: {
          summary: { state: 'failure', total: 2, success: 1, failure: 1, pending: 0 },
          runs: [
            {
              provider: 'github',
              instance: 'github.com',
              id: '801',
              name: 'lint',
              status: 'completed',
              conclusion: 'success',
              job: {
                runId,
                jobId: '801',
                name: 'lint',
                workflowName: 'CI',
                steps: [{ name: 'Run lint', status: 'completed', conclusion: 'success', number: 1 }],
              },
            },
            {
              provider: 'github',
              instance: 'github.com',
              id: '802',
              name: 'unit-tests',
              status: 'completed',
              conclusion: 'failure',
              detailsUrl: 'https://github.com/acme/app/actions/runs/42/job/802',
              annotations: [{ path: 'src/index.ts', startLine: 19, level: 'failure', title: 'Test failed', message: 'Expected true' }],
              job: {
                runId,
                jobId: '802',
                name: 'unit-tests',
                workflowName: 'CI',
                steps: [{ name: 'Run bun test', status: 'completed', conclusion: 'failure', number: 3 }],
              },
            },
          ],
        },
      });
    }
    if (url.pathname === '/api/source-control/github/ci/job-log') {
      return Response.json({
        identity: { provider: 'github', instance: 'github.com' },
        jobId: url.searchParams.get('jobId') ?? '802',
        available: true,
        content: 'FAIL src/index.ts:19\nAssertionError: Expected true\n',
        truncated: true,
      });
    }
    if (url.pathname.endsWith('/location')) {
      return Response.json({ directory: '/repo', project: { id: 'fixture', directory: '/repo', canonical: '/repo' } });
    }
    if (url.pathname.endsWith('/session/active')) {
      return Response.json({});
    }
    return Response.json({ data: [] });
  }, originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { registerRuntimeAPIs } = await import('@/contexts/runtimeAPIRegistry');
  const { I18nProvider } = await import('@/lib/i18n');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { getSourceControlAuthKey, useSourceControlAuthStore } = await import('@/stores/useSourceControlAuthStore');
  const { useSessionUIStore } = await import('@/sync/session-ui-store');
  const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
  const { useInlineCommentDraftStore } = await import('@/stores/useInlineCommentDraftStore');
  const { usePullRequestSelectionStore } = await import('@/stores/usePullRequestSelectionStore');
  const { ProjectCiList } = await import('./ProjectCiList');

  useSourceControlAuthStore.setState({
    entries: {
      [getSourceControlAuthKey({ provider: 'github', instance: 'github.com' })]: {
        status: CONNECTED,
        isLoading: false,
        hasChecked: true,
      },
    },
  });
  useDirectoryStore.setState({ currentDirectory: '/repo' });
  useSessionUIStore.setState({ currentSessionId: 'ses_test_ci', currentSessionDirectory: '/repo' });

  const apis = createWebAPIs();
  registerRuntimeAPIs(apis);

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  const flush = async () => {
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
      });
    }
  };

  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={apis}>
        <I18nProvider>
          <ProjectCiList directory="/repo" workspaceDirectory="/repo" active />
        </I18nProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
  await flush();

  expect(container.textContent).toContain('Commit for 43');
  expect(container.textContent).toContain('1/3 jobs');

  // Filter to Failed runs.
  const failedTab = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === 'Failed');
  expect(failedTab).toBeTruthy();
  await act(async () => {
    failedTab?.click();
  });
  await flush();

  const option = container.querySelector<HTMLElement>('[role="option"]');
  expect(option?.textContent).toContain('Commit for 42');

  // Click into detail view.
  await act(async () => {
    option?.click();
  });
  await flush();

  // Job steps and annotations are visible when the detail opens.
  expect(container.textContent).toContain('unit-tests');
  expect(container.textContent).toContain('Expected true');
  expect(container.textContent).toContain('Run bun test');
  expect(container.textContent).toContain('Run lint');
  expect(requests.some((url) => url.pathname.endsWith('/ci/job-log'))).toBe(false);

  // Load job log on demand.
  const failedJob = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.trim() === 'unit-tests');
  const viewLogBtn = [...(failedJob?.parentElement?.querySelectorAll('button') ?? [])]
    .find((btn) => btn.textContent?.includes('View log'));
  expect(viewLogBtn).toBeTruthy();
  await act(async () => {
    viewLogBtn?.click();
  });
  await flush();

  expect(container.textContent).toContain('FAIL src/index.ts:19');
  expect(container.textContent).toContain('128 KB');

  // Attach failed checks (including loaded log tail) to active session composer.
  const attachBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Attach failed checks'));
  expect(attachBtn).toBeTruthy();
  await act(async () => {
    attachBtn?.click();
  });
  const drafts = useInlineCommentDraftStore.getState().getDrafts({ directory: '/repo', sessionKey: 'ses_test_ci' });
  expect(drafts).toHaveLength(1);
  expect(drafts[0]?.source).toBe('pr-check');
  expect(drafts[0]?.code).toContain('FAIL src/index.ts:19');

  // Clicking a linked PR in CI detail opens the standalone PR surface with that PR queued.
  const { useUIStore } = await import('@/stores/useUIStore');
  const prLinkBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('#12'));
  expect(prLinkBtn).toBeTruthy();
  await act(async () => {
    prLinkBtn?.click();
  });
  expect(useUIStore.getState().contextPanelByDirectory['/repo']?.tabs.some((tab) => tab.mode === 'pr')).toBe(true);

  // Back to list restores the list view.
  const backBtn = [...container.querySelectorAll('button')].find((btn) => btn.textContent?.includes('Back to list'));
  expect(backBtn).toBeTruthy();
  await act(async () => {
    backBtn?.click();
  });
  await flush();
  expect(container.querySelector('[role="listbox"]')).toBeTruthy();

  // Direct navigation via requestCiRun opens the target run detail immediately.
  await act(async () => {
    usePullRequestSelectionStore.getState().requestCiRun('/repo', '/repo', '42');
  });
  await flush();
  expect(container.textContent).toContain('unit-tests');

  await act(async () => {
    root.unmount();
  });
  registerRuntimeAPIs(null);
});

test('ProjectCiList holds requestCiRun until cold repository binding finishes resolving', async () => {
  const bindingDeferred = { resolve: () => {} };
  const bindingGate = new Promise<void>((resolve) => {
    bindingDeferred.resolve = resolve;
  });

  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname === '/api/fs/git-dirs') {
      return Response.json({ repositories: [] });
    }
    if (url.pathname === '/api/git/check') {
      return Response.json({ isGitRepository: true });
    }
    if (url.pathname === '/api/source-control/binding') {
      await bindingGate;
      return Response.json({
        status: 'bound',
        revision: 1,
        repository: {
          supported: true,
          repositoryId: 'repo-cold',
          configRevision: 'rev',
          bare: false,
          remotes: [{ name: 'origin', fetch: ENDPOINT, push: ENDPOINT }],
        },
        binding: {
          repositoryId: 'repo-cold',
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
    }
    if (url.pathname === '/api/source-control/github/ci/run') {
      return Response.json({
        identity: { provider: 'github', instance: 'github.com' },
        project: PROJECT,
        run: makeRun('77', 'completed', 'failure'),
        ci: {
          summary: { state: 'failure', total: 1, success: 0, failure: 1, pending: 0 },
          runs: [{
            provider: 'github',
            instance: 'github.com',
            id: '901',
            name: 'cold-target-job',
            status: 'completed',
            conclusion: 'failure',
            job: { runId: '77', jobId: '901', name: 'cold-target-job', workflowName: 'CI', steps: [] },
          }],
        },
      });
    }
    if (url.pathname === '/api/source-control/github/ci/runs') {
      return Response.json({ project: PROJECT, items: [], page: 1, hasMore: false });
    }
    return Response.json({});
  }, originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { registerRuntimeAPIs } = await import('@/contexts/runtimeAPIRegistry');
  const { I18nProvider } = await import('@/lib/i18n');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { getSourceControlAuthKey, useSourceControlAuthStore } = await import('@/stores/useSourceControlAuthStore');
  const { usePullRequestSelectionStore } = await import('@/stores/usePullRequestSelectionStore');
  const { CiRunsView } = await import('@/components/views/CiRunsView');

  useSourceControlAuthStore.setState({
    entries: {
      [getSourceControlAuthKey({ provider: 'github', instance: 'github.com' })]: {
        status: CONNECTED,
        isLoading: false,
        hasChecked: true,
      },
    },
  });

  const apis = createWebAPIs();
  registerRuntimeAPIs(apis);

  usePullRequestSelectionStore.getState().requestCiRun('/repo-cold', '/repo-cold', '77');

  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={apis}>
        <I18nProvider>
          <CiRunsView directory="/repo-cold" visible />
        </I18nProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
  });

  // Release the cold binding read; the queued CI request must survive the remount and open run #77.
  bindingDeferred.resolve();
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(container.textContent).toContain('cold-target-job');

  await act(async () => {
    root.unmount();
  });
  container.remove();
  registerRuntimeAPIs(null);
});

test('useBranchLatestCiRun loads branch CI when no PR is open and stays idle when disabled', async () => {
  const seenUrls: string[] = [];
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    seenUrls.push(`${url.pathname}?${url.searchParams.toString()}`);
    if (url.pathname === '/api/source-control/binding') {
      return Response.json({
        status: 'bound',
        revision: 1,
        repository: {
          supported: true,
          repositoryId: 'repo-branch',
          configRevision: 'rev',
          bare: false,
          remotes: [{ name: 'origin', fetch: ENDPOINT, push: ENDPOINT }],
        },
        binding: {
          repositoryId: 'repo-branch',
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
    }
    if (url.pathname === '/api/source-control/github/ci/runs') {
      return Response.json({
        project: PROJECT,
        items: [makeRun('88', 'completed', 'success', 'feat/no-pr')],
        page: 1,
        hasMore: false,
      });
    }
    return Response.json({});
  }, originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { registerRuntimeAPIs } = await import('@/contexts/runtimeAPIRegistry');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { getSourceControlAuthKey, useSourceControlAuthStore } = await import('@/stores/useSourceControlAuthStore');
  const { useBranchLatestCiRun, useCiRunsStore } = await import('./ciRunsStore');

  useCiRunsStore.getState().resetForRuntimeSwitch();
  useSourceControlAuthStore.setState({
    entries: {
      [getSourceControlAuthKey({ provider: 'github', instance: 'github.com' })]: {
        status: CONNECTED,
        isLoading: false,
        hasChecked: true,
      },
    },
  });

  const apis = createWebAPIs();
  registerRuntimeAPIs(apis);

  const Probe: React.FC<{ enabled: boolean }> = ({ enabled }) => {
    const state = useBranchLatestCiRun('/repo-branch', 'feat/no-pr', enabled);
    return <div data-run={state.run ? `${state.run.workflowName}#${state.run.runNumber}:${state.run.jobSummary?.success}/${state.run.jobSummary?.total}` : 'none'} />;
  };

  const host = document.createElement('div');
  const root = createRoot(host);

  await act(async () => {
    root.render(<RuntimeAPIContext.Provider value={apis}><Probe enabled={false} /></RuntimeAPIContext.Provider>);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
  expect(seenUrls.some((u) => u.startsWith('/api/source-control/github/ci/runs'))).toBe(false);

  await act(async () => {
    root.render(<RuntimeAPIContext.Provider value={apis}><Probe enabled /></RuntimeAPIContext.Provider>);
  });
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(host.querySelector('[data-run]')?.getAttribute('data-run')).toBe('CI#88:3/3');

  await act(async () => {
    root.unmount();
  });
  registerRuntimeAPIs(null);
});

test('CiRunsView renders GitLab unsupported notice when bound repository is GitLab', async () => {
  const gitlabEndpoint = { displayUrl: 'https://gitlab.com/acme/app', fingerprint: 'gitlab-origin' };
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    if (url.pathname === '/api/source-control/binding') {
      return Response.json({
        status: 'bound',
        revision: 1,
        repository: {
          supported: true,
          repositoryId: 'repo-gitlab',
          configRevision: 'rev',
          bare: false,
          remotes: [{ name: 'origin', fetch: gitlabEndpoint, push: gitlabEndpoint }],
        },
        binding: {
          repositoryId: 'repo-gitlab',
          configRevision: 'rev',
          revision: 1,
          state: 'bound',
          providers: [{
            provider: 'gitlab',
            instance: 'https://gitlab.com',
            accountId: 'gitlab#1',
            primaryRemote: 'origin',
            readiness: 'ready',
            endpoint: gitlabEndpoint,
          }],
          remotes: [],
          auxiliary: [],
        },
      });
    }
    return Response.json({});
  }, originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { registerRuntimeAPIs } = await import('@/contexts/runtimeAPIRegistry');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { useGitStore } = await import('@/stores/useGitStore');
  const { CiRunsView } = await import('../CiRunsView');

  useGitStore.getState().setActiveDirectory('/repo-gitlab');
  const existingGitLabState = useGitStore.getState().getDirectoryState('/repo-gitlab');
  if (existingGitLabState) {
    const directories = new Map(useGitStore.getState().directories);
    directories.set('/repo-gitlab', {
      ...existingGitLabState,
      isGitRepo: true,
      status: { current: 'main', tracking: null, ahead: 0, behind: 0, files: [], isClean: true, diffStats: { staged: {}, working: {} } },
    });
    useGitStore.setState({ directories });
  }

  const apis = createWebAPIs();
  registerRuntimeAPIs(apis);

  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={apis}>
        <I18nProvider>
          <CiRunsView directory="/repo-gitlab" visible />
        </I18nProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  expect(host.textContent).toContain('GitHub repositories only');

  await act(async () => {
    root.unmount();
  });
  registerRuntimeAPIs(null);
});

test('the all-projects CI list omits empty groups and can refresh them into view', async () => {
  const { createRoot } = await import('react-dom/client');
  const { I18nProvider } = await import('@/lib/i18n');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { registerRuntimeAPIs } = await import('@/contexts/runtimeAPIRegistry');
  const { createWebAPIs } = await import('../../../../../web/src/api/index');
  const { useGitStore } = await import('@/stores/useGitStore');
  const { useProjectsStore } = await import('@/stores/useProjectsStore');
  const { useUIStore } = await import('@/stores/useUIStore');
  const { getSourceControlAuthKey, useSourceControlAuthStore } = await import('@/stores/useSourceControlAuthStore');
  const { CiRunsView } = await import('../CiRunsView');
  const { usePullRequestSelectionStore } = await import('@/stores/usePullRequestSelectionStore');

  const alpha = { id: 'ci-alpha', path: '/ci-alpha', label: 'Alpha' };
  const beta = { id: 'ci-beta', path: '/ci-beta', label: 'Beta' };
  const unbound = { id: 'ci-unbound', path: '/ci-unbound', label: 'Unbound' };
  const folder = { id: 'ci-folder', path: '/ci-folder', label: 'Folder' };
  const projects = [alpha, beta, unbound, folder];
  const savedProjects = useProjectsStore.getState().projects;
  const savedScope = useUIStore.getState().showAllWorkspaceProjects;
  const { directories, activeDirectory, nestedReposByRoot, nestedRepoSelection, autoNestedRepoSelections } = useGitStore.getState();
  const nested = ['/ci-folder/with-runs', '/ci-folder/without-remote'];
  const previousFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ repositories: [] }), originalFetch);
  useProjectsStore.setState({ projects });
  useUIStore.setState({ showAllWorkspaceProjects: true });
  for (const project of projects) {
    useGitStore.getState().setActiveDirectory(project.path);
    const current = useGitStore.getState().getDirectoryState(project.path);
    if (!current) throw new Error('Expected a registered checkout');
    useGitStore.setState(state => ({ directories: new Map(state.directories).set(project.path, { ...current, isGitRepo: project !== folder }) }));
  }

  let finishFirstRead = () => {};
  const firstRead = new Promise<void>(resolve => { finishFirstRead = resolve; });
  let finishSlowPage = () => {};
  const slowPage = new Promise<void>(resolve => { finishSlowPage = resolve; });
  let betaResult: 'empty' | 'error' | 'more' | 'hasRuns' = 'empty';
  const base = createWebAPIs();
  const apis = {
    ...base,
    sourceControl: {
      ...base.sourceControl,
      authStatus: async () => CONNECTED,
      repositoryBinding: async (directory: string) => (directory === unbound.path || directory === nested[1]) ? {
        status: 'missing' as const, binding: null, revision: 1,
        repository: { supported: true, repositoryId: directory, configRevision: 'rev', bare: false, remotes: [] },
      } : ({
        status: 'bound' as const,
        revision: 1,
        repository: {
          supported: true, repositoryId: directory, configRevision: 'rev', bare: false,
          remotes: [{ name: 'origin', fetch: ENDPOINT, push: ENDPOINT }],
        },
        binding: {
          repositoryId: directory, configRevision: 'rev', revision: 1, state: 'bound' as const,
          providers: [{ provider: 'github' as const, instance: 'github.com', accountId: ACCOUNT_ID, primaryRemote: 'origin',
            readiness: 'ready' as const, endpoint: ENDPOINT }],
          remotes: [], auxiliary: [],
        },
      }),
      ciRunsList: async (...[context, options]: Parameters<typeof base.sourceControl.ciRunsList>) => {
        const page = options?.page ?? 1;
        const isBeta = context.directory === beta.path;
        if (options?.status === 'active') return { project: PROJECT, items: [], page, hasMore: false };
        if (options?.status === 'failure') {
          if (!isBeta && page > 1) await slowPage;
          const items = isBeta && page === 3 ? [makeRun('61', 'completed', 'failure')] : [];
          return { project: PROJECT, items, page, hasMore: page < (isBeta ? 3 : 2) };
        }
        if (isBeta) await firstRead;
        if (isBeta && betaResult === 'error') throw new Error('CI temporarily unavailable');
        const hasMore = isBeta && betaResult === 'more' && page === 1;
        const match = !isBeta || betaResult === 'hasRuns' || (betaResult === 'more' && page === 2);
        const items = match ? [makeRun(isBeta ? '52' : '51', 'completed', 'failure')] : [];
        return { project: PROJECT, items, page, hasMore };
      },
      ciRunDetail: async (...[context, runId]: Parameters<typeof base.sourceControl.ciRunDetail>) => ({
        identity: context, project: PROJECT, run: makeRun(runId, 'completed', 'failure'), ci: null,
      }),
      refreshProviderReads: async () => {},
    },
  };
  useSourceControlAuthStore.setState(state => ({
    entries: { ...state.entries, [getSourceControlAuthKey(CONNECTED)]: { status: CONNECTED, isLoading: false, hasChecked: true } },
  }));
  registerRuntimeAPIs(apis);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const heading = (projectId: string) => container.querySelector<HTMLButtonElement>(`[data-workspace-project-group="${projectId}"]:not([hidden]) h3 button`);
  let now = Date.now();
  const clock = spyOn(Date, 'now').mockImplementation(() => now);
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === label);
    if (!button) throw new Error(`Missing button: ${label}`);
    await act(async () => button.click());
  };
  const refresh = async () => {
    const refreshButton = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh list"]');
    expect(refreshButton).toBeTruthy();
    await act(async () => refreshButton?.click());
  };

  try {
    await act(async () => root.render(
      <RuntimeAPIContext.Provider value={apis}>
        <I18nProvider><CiRunsView directory={alpha.path} /></I18nProvider>
      </RuntimeAPIContext.Provider>,
    ));
    expect(heading(alpha.id)).toBeTruthy();
    expect(heading(beta.id)).toBeNull();
    await act(async () => finishFirstRead());
    expect(heading(beta.id)).toBeNull();

    expect(heading(unbound.id)).toBeNull();
    expect(heading(folder.id)).toBeNull();
    expect(container.textContent).toContain("2 repositories aren't included");

    await click('Running');
    expect(container.querySelector('h3')).toBeNull();
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.textContent).toContain('No workflow runs match the current filter.');
    await click('Current branch');
    expect(container.querySelector('h3')).toBeNull();
    expect(container.textContent).toContain('Check out a branch');
    await click('All runs');

    betaResult = 'error';
    await refresh();
    expect(heading(beta.id)).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('CI temporarily unavailable');

    betaResult = 'more';
    await act(async () => container.querySelector<HTMLButtonElement>('[role="alert"] button')?.click());
    expect(heading(beta.id)).toBeNull();
    await click('Load more runs');
    expect(heading(beta.id)?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => heading(beta.id)?.click());
    expect(container.querySelector(`[data-workspace-project-group="${beta.id}"] [role="option"]`)?.textContent).toContain('Commit for 52');
    betaResult = 'error';
    await refresh();
    expect(heading(beta.id)?.getAttribute('aria-expanded')).toBe('true');
    expect(container.textContent).toContain('Commit for 52');
    await act(async () => heading(beta.id)?.click());
    expect(heading(beta.id)?.getAttribute('aria-expanded')).toBe('false');

    betaResult = 'empty';
    await refresh();
    expect(heading(beta.id)).toBeNull();
    betaResult = 'hasRuns';
    now += 31_000;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(heading(beta.id)?.getAttribute('aria-expanded')).toBe('false');

    await click('Running');
    expect(heading(beta.id)).toBeNull();
    await act(async () => {
      usePullRequestSelectionStore.getState().requestCiRun(alpha.path, beta.path, '77');
    });
    expect(container.querySelector('[data-workspace-panel-detail="ci-beta"]')?.textContent).toContain('Commit for 77');
    await click('Back to list');
    expect(heading(beta.id)).toBeNull();
    expect(container.textContent).toContain('No workflow runs match the current filter.');

    await click('Failed');
    await click('Load more runs');
    expect(container.querySelector('h3')).toBeNull();
    await click('Load more runs');
    expect(container.textContent).toContain('Commit for 61');
    await act(async () => finishSlowPage());

    await click('All runs');
    await act(async () => {
      const state = useGitStore.getState();
      const next = new Map(state.directories);
      const checkout = next.get(alpha.path);
      if (!checkout) throw new Error('Missing checkout');
      for (const path of nested) next.set(path, { ...checkout, isGitRepo: true });
      useGitStore.setState({
        directories: next,
        nestedReposByRoot: new Map(state.nestedReposByRoot).set(folder.path, { repositories: nested, completeness: 'complete' }),
      });
    });
    await act(async () => heading(folder.id)?.click());
    const picker = () => container.querySelector('[data-git-header-repository]');
    expect(picker()?.textContent).toContain('with-runs');
    await act(async () => useGitStore.getState().selectNestedRepo(folder.path, nested[1], { persist: false }));
    expect(heading(folder.id)).toBeNull();
    expect(container.textContent).not.toContain('without-remote');
    expect(container.textContent).toContain('Switch repository');
    await act(async () => useGitStore.getState().selectNestedRepo(folder.path, nested[0], { persist: false }));
    expect(heading(folder.id)?.getAttribute('aria-expanded')).toBe('true');
  } finally {
    finishSlowPage();
    await act(async () => root.unmount());
    clock.mockRestore();
    registerRuntimeAPIs(null);
    useProjectsStore.setState({ projects: savedProjects });
    useUIStore.setState({ showAllWorkspaceProjects: savedScope });
    useGitStore.setState({ directories, activeDirectory, nestedReposByRoot, nestedRepoSelection, autoNestedRepoSelections });
    globalThis.fetch = previousFetch;
    container.remove();
  }
});
