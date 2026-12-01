import React, { act } from 'react';
import { expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { GitHubPullReference } from '@/lib/api/types';
import type { SourceControlAuthStatus } from '@/lib/source-control/types';
import type { ReferenceBrowser } from './useReferenceBrowser';

const ACCOUNT_ID = 'github.com#7';
const PROJECT_CHECKOUTS = ['/repo', '/other-repo', '/worktree'];
const ENDPOINT = { displayUrl: 'https://github.com/acme/app', fingerprint: 'origin-fetch' };
const USER = { provider: 'github' as const, instance: 'github.com', id: '7', username: 'octocat' };
const CONNECTED: SourceControlAuthStatus = {
  provider: 'github', instance: 'github.com', status: 'connected', connected: true, user: USER,
  accounts: [{ id: ACCOUNT_ID, credentialId: ACCOUNT_ID, credentialRevision: 1, providerUserId: 'github.com#7',
    providerUserStatus: 'available', user: USER, current: true, source: 'oauth', status: 'valid' }],
};
const pull = (number: number, owner = 'acme', state?: GitHubPullReference['state']): GitHubPullReference => ({
  kind: 'pull', number, title: `PR ${number}`, url: `https://github.com/${owner}/app/pull/${number}`,
  body: '', bodyTruncated: false, createdAt: null, updatedAt: null, author: null, labels: [], commentCount: 0,
  sourceRepo: { owner, repo: 'app', source: 'origin' }, state: state ?? (owner === 'upstream' ? number === 2 ? 'merged' : 'closed' : 'open'), draft: false,
  head: `branch-${number}`, base: 'main', headSha: `sha-${number}`, headRepo: null,
});

test('project PR browsing isolates filters, pagination and late reads and pauses while hidden', async () => {
  const dom = new Window({ url: 'http://localhost' });
  for (const [name, value] of Object.entries({
    window: dom, document: dom.document, navigator: dom.navigator, location: dom.location, localStorage: dom.localStorage,
    Element: dom.Element, HTMLElement: dom.HTMLElement, Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent, KeyboardEvent: dom.KeyboardEvent,
    MutationObserver: dom.MutationObserver, IS_REACT_ACT_ENVIRONMENT: true,
  })) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });

  const requests: URL[] = [];
  const originalFetch = globalThis.fetch;
  let failNextPage = false;
  let failRefresh = false;
  let oldServer = false;
  let verdictApplied = false;
  let holdStatuses = true;
  let releaseStatuses: (() => void) | undefined;
  let releaseOld: (() => void) | undefined;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    requests.push(url);
    if (url.pathname === '/api/source-control/binding') return Response.json({
      status: 'bound', revision: 1,
      repository: { supported: true, repositoryId: 'repo', configRevision: 'rev', bare: false,
        remotes: [{ name: 'origin', fetch: ENDPOINT, push: ENDPOINT }] },
      binding: { repositoryId: 'repo', configRevision: 'rev', revision: 1, state: 'bound',
        providers: [{ provider: 'github', instance: 'github.com', accountId: ACCOUNT_ID, primaryRemote: 'origin', readiness: 'ready', endpoint: ENDPOINT }], remotes: [], auxiliary: [] },
    });
    if (url.pathname.endsWith('/read-cache/refresh')) {
      verdictApplied = true;
      return Response.json({ error: 'Cache refresh unavailable' }, { status: 503 });
    }
    if (url.pathname === '/api/source-control/github/references') {
      if (failRefresh || (failNextPage && url.searchParams.has('cursor'))) return Response.json({ error: 'fixture unavailable' }, { status: 503 });
      const query = url.searchParams.get('query');
      if (query === 'old') await new Promise<void>((resolve) => { releaseOld = resolve; });
      const owner = url.searchParams.get('scope') === 'network' ? 'upstream' : 'acme';
      const otherPullNumber = owner === 'acme' && url.searchParams.get('people') === 'any' ? 4 : 2;
      const nextPage = url.searchParams.has('cursor');
      const page = url.searchParams.get('state') === 'closed'
        ? (nextPage ? [pull(6, owner, 'closed')] : [pull(4, owner, 'closed'), pull(5, owner, 'merged'), { ...pull(7, owner, 'closed'), draft: true }])
        : nextPage
        ? [pull(3, owner)]
        : [{ ...pull(1, owner), title: verdictApplied ? 'PR after review' : 'PR 1' }, pull(otherPullNumber, owner)];
      const items = query === 'terminal' ? [pull(92, owner, 'merged'), pull(93, owner, 'closed')]
        : query === 'mixed' ? [...Array.from({ length: 7 }, (_, index) => pull(10 + index, owner)), { ...pull(17, owner), draft: true }]
        : query === 'draft' ? [{ ...pull(94, owner, 'open'), draft: true }]
        : query ? [pull(query === 'old' ? 90 : 91, owner)] : page;
      return Response.json({ connected: true, scope: oldServer ? undefined : url.searchParams.get('scope'), repo: { owner: 'acme', repo: 'app', url: 'https://github.com/acme/app' }, items,
        cursor: query || url.searchParams.has('cursor') ? null : 'next', hasMore: !query && !url.searchParams.has('cursor'), total: query ? 1200 : 3 });
    }
    if (url.pathname === '/api/source-control/github/references/detail') return Response.json({ connected: true,
      detail: { number: Number(url.searchParams.get('number')), comments: [], commentTotal: 0, pull: null } });
    if (url.pathname.endsWith('/references/across')) {
      const nextPage = JSON.parse(String(init?.body ?? '{}')).cursor === 'next';
      const items = nextPage ? [{ ...pull(53), directory: '/worktree' }]
        : [{ ...pull(51), directory: '/repo' }, { ...pull(52), directory: '/other-repo', draft: true }];
      return Response.json({ scope: 'repository', items, hasMore: !nextPage, cursor: nextPage ? null : 'next', total: 3,
        repositories: PROJECT_CHECKOUTS.map(directory => ({
          directory, status: 'included', repo: { owner: 'acme', repo: 'app', url: 'https://github.com/acme/app' },
        })),
      });
    }
    if (url.pathname === '/api/source-control/github/references/status') {
      if (holdStatuses) await new Promise<void>((resolve) => { releaseStatuses = resolve; });
      const numbers = (url.searchParams.get('pulls') ?? '').split(',').map((ref) => Number(ref.split('#')[1]));
      if (numbers.includes(52)) return Response.json({ error: 'fixture status unavailable' }, { status: 503 });
      return Response.json({ connected: true, statuses: numbers.map((number) => {
        const state = number === 10 ? 'failure' : number === 11 ? 'pending' : number === 14 ? 'unknown' : 'success';
        const conflicting = number === 12 || (number === 2 && !verdictApplied);
        return { owner: 'acme', repo: 'app', number,
          checks: { state, total: state === 'unknown' ? 0 : 2, success: state === 'success' ? 2 : 0,
            failure: state === 'failure' ? 2 : 0, pending: state === 'pending' ? 2 : 0 },
          mergeable: number === 13 ? null : !conflicting,
          mergeableState: conflicting || number === 16 ? 'dirty' : number === 15 ? 'blocked' : 'clean' };
      }) });
    }
    if (url.pathname.endsWith('/location')) return Response.json({ directory: '/repo', project: { id: 'fixture', directory: '/repo', canonical: '/repo' } });
    if (url.pathname.endsWith('/session/active')) return Response.json({});
    return Response.json({ data: [] });
  }, originalFetch);

  const { createRoot } = await import('react-dom/client');
  const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
  const { I18nProvider } = await import('@/lib/i18n');
  const { createWebAPIs } = await import('../../../../web/src/api/index');
  const { useSourceControlProviderRegistry } = await import('@/lib/source-control/providers/registry');
  const { githubLikeDescriptor } = await import('@/lib/source-control/providers/descriptor.fixture');
  const { getSourceControlAuthKey, useSourceControlAuthStore } = await import('@/stores/useSourceControlAuthStore');
  const { getRuntimeKey } = await import('@/lib/runtime-switch');
  const { trackedItemKey } = await import('@/lib/trackedItems/model');
  const { useTrackedItemsStore } = await import('@/stores/useTrackedItemsStore');
  const { useReferenceBrowser } = await import('./useReferenceBrowser');
  const { refreshProjectPullLists } = await import('./referenceSources');
  const { revalidateReferences } = await import('./referenceCache');
  const { referencePickerItemKey } = await import('./referencePickerItems');
  const provider = githubLikeDescriptor();
  const descriptor = { ...provider, features: { ...provider.features, referenceSearch: true, referenceDetail: true, listStatuses: true, referencesAcross: true } };
  useSourceControlProviderRegistry.setState({ ordered: [descriptor], byId: new Map([[descriptor.id, descriptor]]), status: 'ready', holdsList: true });
  useSourceControlAuthStore.setState({ entries: {
    [getSourceControlAuthKey({ provider: 'github', instance: 'github.com' })]: { status: CONNECTED, isLoading: false, hasChecked: true },
  } });
  const apis = createWebAPIs();
  let project: ReferenceBrowser | undefined;
  let board: ReferenceBrowser | undefined;
  const current = () => { if (!project) throw new Error('Project browser has not mounted'); return project; };
  const boardBrowser = () => { if (!board) throw new Error('Board has not mounted'); return board; };
  const groupForItem: NonNullable<Parameters<typeof useReferenceBrowser>[0]['groupForItem']> = item => ({
    key: item.source === 'repository' && item.directory === '/other-repo' ? 'other' : 'first',
    label: 'Same project name',
  });
  const Probe: React.FC<{ mode: 'references' | 'project-pulls'; active?: boolean; directory?: string; grouped?: boolean }> = ({ mode, active = true, directory = '/repo', grouped = false }) => {
    const browser = useReferenceBrowser({ source: 'repository', directory, isMobile: false, initialGitHubKind: 'pull', mode, active,
      directories: grouped ? PROJECT_CHECKOUTS : null, groupForItem: grouped ? groupForItem : undefined });
    if (mode === 'project-pulls') project = browser;
    else board = browser;
    return <div>{grouped ? <input onKeyDown={browser.handleNavigationKey} /> : null}{browser.items.map(referencePickerItemKey).join(',')}</div>;
  };
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = async (active = true, directory = '/repo', grouped = false) => {
    await act(async () => root.render(<RuntimeAPIContext.Provider value={apis}><I18nProvider>
      <Probe mode="references" /><Probe mode="project-pulls" active={active} directory={directory} grouped={grouped} />
    </I18nProvider></RuntimeAPIContext.Provider>));
  };
  const until = async (predicate: () => boolean) => {
    for (let i = 0; i < 120 && !predicate(); i += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(predicate()).toBe(true);
  };
  const listRequests = () => requests.filter((url) => url.pathname.endsWith('/references') && url.searchParams.get('scope') === 'repository');
  const numbers = () => current().items.flatMap((item) => item.source === 'repository' ? [item.reference.number] : []);
  const states = () => current().items.flatMap((item) => item.source === 'repository' ? [item.reference.state] : []);
  const statusRequestsFor = (number: number) => requests.filter(url => url.pathname.endsWith('/references/status')
    && url.searchParams.get('pulls')?.split(',').includes(`acme/app#${number}`));
  const followPassingChecks = (number: number, headSha: string, fetchedAt: number, draft = false) => {
    const item = { provider: 'github', instance: 'github.com', accountId: ACCOUNT_ID, kind: 'pull', owner: 'acme', repo: 'app', number } as const;
    useTrackedItemsStore.getState().apply(getRuntimeKey(), [{ key: trackedItemKey(item), record: {
      type: 'pull', item, fetchedAt, state: { owner: item.owner, repo: item.repo, number, state: 'open', draft,
        title: `PR ${number}`, headSha, checks: { state: 'success', total: 1, success: 1, failure: 0, pending: 0 }, mergeable: true, mergeableState: 'clean' },
    } }]);
  };

  try {
    await render();
    await until(() => current().list.status === 'ready');
    expect(current().repositoryFilter).toEqual({ state: 'open', people: 'mine', labels: [] });
    expect(listRequests()).toHaveLength(1);
    expect(listRequests()[0]?.searchParams.get('kind')).toBe('pull');
    expect(listRequests()[0]?.searchParams.get('state')).toBe('open');
    expect(listRequests()[0]?.searchParams.get('people')).toBe('mine');
    await until(() => releaseStatuses !== undefined);
    expect(numbers()).toEqual([1, 2]);
    await act(async () => followPassingChecks(1, 'previous-head', Date.now() - 60_000));
    expect(current().pullStatusOf(pull(1)).status).toBe('loading');
    failNextPage = true;
    await act(async () => current().list.loadMore());
    await until(() => Boolean(current().list.error));
    expect(listRequests().at(-1)?.searchParams.get('cursor')).toBe('next');
    expect(numbers()).toEqual([1, 2]);
    failNextPage = false;
    holdStatuses = false;
    await act(async () => releaseStatuses?.());
    expect(current().items[0]).toMatchObject({ source: 'repository', reference: { sourceRepo: { owner: 'acme' } } });
    expect(current().previewItem).toBeNull();
    expect(requests.some((url) => url.pathname.endsWith('/references/detail') && url.searchParams.get('owner') === 'acme')).toBe(false);
    await until(() => current().pullStatusOf(pull(2)).status === 'ready');
    expect(numbers()).toEqual([1, 2]);
    expect(current().pullStatusOf(pull(2))).toMatchObject({ status: 'ready', value: { mergeable: false, mergeableState: 'dirty' } });
    expect(current().pullStatusOf(pull(1))).toMatchObject({ status: 'ready', value: { checks: { state: 'success', total: 2 } } });
    expect(requests.filter((url) => url.pathname.endsWith('/references/status')).map((url) => url.searchParams.get('pulls'))).toEqual(['acme/app#1,acme/app#2']);
    expect(boardBrowser().pullStatusOf(pull(2, 'upstream')).status).toBe('idle');

    const beforeReview = listRequests().length;
    await act(async () => refreshProjectPullLists(apis.sourceControl, { provider: 'github', instance: 'github.com', accountId: ACCOUNT_ID,
      repositoryId: 'repo', bindingRevision: 1, primaryRemote: 'origin', directory: '/repo' }));
    await until(() => current().list.items[0]?.title === 'PR after review');
    expect(listRequests()).toHaveLength(beforeReview + 1);
    expect(current().list.pageReads[0]?.read.forced).toBe(true);
    expect(current().items).toHaveLength(2);
    await until(() => {
      const status = current().pullStatusOf(pull(1));
      return status.status === 'ready' && status.value?.mergeable === true;
    });

    await act(async () => boardBrowser().selectRepositoryFilter({ state: 'open', people: 'created' }));
    expect(current().repositoryFilter).toEqual({ state: 'open', people: 'mine', labels: [] });
    await act(async () => current().list.loadMore());
    await until(() => numbers().length === 3);
    expect(current().list.hasMore).toBe(false);

    failRefresh = true;
    await act(async () => { await current().list.retry(); });
    expect(current().list.status).toBe('ready');
    expect(current().list.items).toHaveLength(3);
    expect(current().list.error).toContain('fixture unavailable');
    failRefresh = false;

    const laterPageItem = current().items[2];
    if (!laterPageItem) throw new Error('Expected a PR from the second page');
    await act(async () => current().showItem(referencePickerItemKey(laterPageItem)));
    await act(async () => { await current().list.retry(); });
    expect(numbers()).toEqual([1, 2]);
    expect(current().previewItem).toEqual(laterPageItem);
    await act(async () => current().closeMobilePreview());

    const first = current().items[0];
    if (!first) throw new Error('Expected a listed PR');
    await act(async () => current().showItem(referencePickerItemKey(first)));
    await until(() => current().repositoryDetail.status === 'ready');
    const detailRequest = requests.find((url) => url.pathname.endsWith('/references/detail') && url.searchParams.get('owner') === 'acme' && url.searchParams.get('number') === '1');
    expect(detailRequest?.searchParams.get('owner')).toBe('acme');
    expect(detailRequest?.searchParams.get('number')).toBe('1');
    await act(async () => current().closeMobilePreview());
    expect(current().previewItem).toBeNull();

    const returned = { source: 'repository' as const, reference: { ...pull(500), draft: true } };
    await act(async () => current().openItem(returned));
    expect(current().previewItem).toEqual(returned);
    expect(numbers()).not.toContain(500);
    await act(async () => current().closeMobilePreview());

    await act(async () => current().selectRepositoryFilter({ people: 'any' }));
    expect(current().repositoryFilter).toEqual({ state: 'open', people: 'any', labels: [] });
    await until(() => numbers().includes(4));
    expect(states()).toEqual(['open', 'open']);
    await act(async () => current().list.loadMore());
    await until(() => !current().list.hasMore && current().items.length === 3);
    expect(states()).toEqual(['open', 'open', 'open']);
    await until(() => current().pullStatusOf(pull(4)).status === 'ready');
    const openStatusReads = statusRequestsFor(4).length;

    await act(async () => current().selectRepositoryFilter({ state: 'closed' }));
    expect(current().repositoryFilter).toEqual({ state: 'closed', people: 'any', labels: [] });
    await until(() => numbers().includes(5));
    expect(states()).toEqual(['closed', 'merged']);
    await until(() => current().pullStatusOf(pull(4, 'acme', 'closed')).status === 'ready');
    expect(statusRequestsFor(4)).toHaveLength(openStatusReads + 1);
    await act(async () => current().list.loadMore());
    await until(() => numbers().includes(6));
    expect(states()).toEqual(['closed', 'merged', 'closed']);
    expect(listRequests().filter(url => url.searchParams.get('state') === 'closed')
      .map(url => [url.searchParams.get('people'), url.searchParams.get('cursor')])).toEqual([['any', null], ['any', 'next']]);
    await act(async () => current().selectRepositoryFilter({ people: 'assigned' }));
    expect(current().repositoryFilter.people).toBe('any');
    await act(async () => current().selectRepositoryFilter({ people: 'mine' }));
    expect(current().repositoryFilter).toEqual({ state: 'open', people: 'mine', labels: [] });
    expect(current().projectAllState).toBe('closed');
    await until(() => numbers().includes(2) && !numbers().includes(4));
    await act(async () => current().selectRepositoryKind('issue'));
    expect(current().repositoryKind).toBe('pull');
    await render(false); await render(true);
    expect(current().repositoryFilter.people).toBe('mine');

    await act(async () => current().setQuery('mixed'));
    await until(() => current().pullStatusOf(pull(17)).status === 'ready');
    const mixedPullNumbers = [10, 11, 12, 13, 14, 15, 16, 17];
    expect(numbers()).toEqual(mixedPullNumbers);
    const observedAt = Date.now();
    await act(async () => followPassingChecks(11, 'sha-11', observedAt, true));
    expect(numbers()).toEqual(mixedPullNumbers);
    expect(current().items[1]).toMatchObject({ reference: { number: 11, draft: true } });
    await act(async () => followPassingChecks(11, 'sha-11', observedAt + 1));
    expect(numbers()).toEqual(mixedPullNumbers);
    expect(current().items[1]).toMatchObject({ reference: { number: 11, draft: false } });

    await act(async () => current().setQuery('terminal'));
    await until(() => current().list.items.some(item => 'number' in item && item.number === 92));
    expect(current().items).toEqual([]);
    expect(requests.filter(url => url.pathname.endsWith('/references/status')).some(url => /#9[23]/.test(url.searchParams.get('pulls') ?? ''))).toBe(false);

    await act(async () => current().selectRepositoryFilter({ people: 'any' }));
    expect(current().repositoryFilter.state).toBe('closed');
    await until(() => numbers().includes(92));
    expect(states()).toEqual(['merged', 'closed']);

    await act(async () => current().selectRepositoryFilter({ state: 'open' }));
    expect(current().repositoryFilter).toEqual({ state: 'open', people: 'any', labels: [] });
    await until(() => current().list.items.some(item => 'number' in item && item.number === 92));
    expect(current().items).toEqual([]);

    await act(async () => current().selectRepositoryFilter({ people: 'mine', state: 'closed' }));
    await until(() => numbers().includes(92));
    expect(states()).toEqual(['merged', 'closed']);
    expect(listRequests().some(url => url.searchParams.get('people') === 'mine' && url.searchParams.get('state') === 'closed')).toBe(true);
    await act(async () => current().selectRepositoryFilter({ people: 'any' }));
    expect(current().repositoryFilter.state).toBe('open');
    await act(async () => current().selectRepositoryFilter({ people: 'mine' }));
    expect(current().repositoryFilter.state).toBe('closed');
    await act(async () => current().selectRepositoryFilter({ people: 'any' }));

    await act(async () => { current().setQuery('draft'); boardBrowser().setQuery('draft'); });
    await until(() => current().list.items.some(item => 'number' in item && item.number === 94));
    expect(current().items).toEqual([]);
    await until(() => boardBrowser().items.some(item => item.source === 'repository' && item.reference.number === 94));
    await act(async () => current().selectRepositoryFilter({ people: 'mine', state: 'open' }));
    await until(() => numbers().includes(94));

    await act(async () => current().setQuery('old'));
    await until(() => releaseOld !== undefined);
    await act(async () => current().setQuery('new'));
    await until(() => numbers()[0] === 91);
    await act(async () => releaseOld?.());
    expect(numbers()[0]).toBe(91);
    expect(current().list.total).toBe(1200);

    await render(false);
    const count = listRequests().length;
    await act(async () => { current().setQuery('hidden'); revalidateReferences(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 350)); });
    expect(listRequests()).toHaveLength(count);
    await render(true);
    await until(() => listRequests().length > count);
    expect(current().query).toBe('hidden');

    await render(true, '/other-repo');
    await until(() => listRequests().some((url) => url.searchParams.get('directory') === '/other-repo'));
    expect(current().directory).toBe('/other-repo');
    oldServer = true;
    await render(true, '/older-server-repo');
    await until(() => current().list.status === 'error');
    expect(current().list.items).toHaveLength(0);
    expect(current().list.error).toContain('Restart OpenChamber');

    await act(async () => current().setQuery(''));
    await render(true, '/repo', true);
    await until(() => numbers().includes(52));
    expect(numbers()).toEqual([51, 52]);
    await until(() => current().pullStatusOf({ ...pull(52), draft: true }, '/other-repo').status === 'error');
    expect(current().list.error).toBeNull();
    await act(async () => current().toggleItemGroup('first'));
    expect(numbers()).toEqual([52]);
    expect(current().highlightedItem).toMatchObject({ reference: { number: 52 } });
    const input = container.querySelector('input');
    if (!input) throw new Error('Missing PR search input');
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(current().list.items).toHaveLength(2);
    expect(current().list.loadingMore).toBe(false);
    await act(async () => current().list.loadMore());
    await until(() => current().list.items.length === 3);
    expect(numbers()).toEqual([52]);
    await act(async () => current().toggleItemGroup('first'));
    expect(current().itemGroups?.map(group => group.key)).toEqual(['first', 'other']);
    expect(numbers()).toEqual([51, 53, 52]);
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
    expect(current().highlightedItem).toMatchObject({ reference: { number: 53 } });
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true, bubbles: true })));
    expect(current().highlightedItem).toMatchObject({ reference: { number: 52 } });
  } finally {
    await act(async () => root.unmount());
    globalThis.fetch = originalFetch;
    dom.happyDOM.cancelAsync();
  }
});
