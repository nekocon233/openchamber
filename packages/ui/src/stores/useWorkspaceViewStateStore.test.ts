import { afterAll, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

const dom = new Window({ url: 'http://localhost' });
const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
Object.defineProperty(globalThis, 'window', { configurable: true, value: dom });
const { useWorkspaceViewStateStore: views, readWorkspaceViewState: read, workspaceViewKey } = await import('./useWorkspaceViewStateStore');
const { useWorkspaceDraftStore: drafts } = await import('./useWorkspaceDraftStore');
const { flushDeferredSafeStorage } = await import('./utils/safeStorage');
const owner = (runtime: string, project: string) => {
  const key = workspaceViewKey(runtime, project);
  if (!key) throw new Error('Missing test owner');
  return key;
};
afterAll(() => {
  if (original) Object.defineProperty(globalThis, 'window', original);
  else Reflect.deleteProperty(globalThis, 'window');
  dom.happyDOM.cancelAsync();
});

test('each project and runtime retains its own columns without notifying an unchanged selection', () => {
  const a = owner('host-a', '/a'); const b = owner('host-a', '/b');
  views.getState().update('pullRequest', a, previous => ({ ...previous, people: 'mine', allState: 'closed', query: 'fix' }));
  const selection = read(views.getState(), 'pullRequest', a);
  views.getState().update('pullRequest', b, previous => ({ ...previous, people: 'any' }));
  expect(read(views.getState(), 'pullRequest', a)).toBe(selection);
  expect(read(views.getState(), 'pullRequest', b).allState).toBe('open');
  expect(read(views.getState(), 'pullRequest', owner('host-b', '/a')).people).toBe('mine');
  expect(workspaceViewKey('host-a', '/a/')).toBe(a);
});

test('columns, opened entries and unfinished text round trip through page hide and hydration', async () => {
  const a = owner('host-a', '/a');
  const link = { sourceDirectory: '/b', url: 'https://github.com/acme/app/pull/42' } as const;
  const workspaceDetail = { projectId: 'project-b', directory: '/b-worktree', repositoryIdentity: 'bound-repository', runId: '9002' };
  const returnTo = { ...link, workspaceDirectory: '/a', tab: 'linked', repositoryIdentity: 'bound-repository',
    source: { kind: 'pr', number: 42, sourceRepo: { owner: 'acme', repo: 'app' } }, navigation: null } as const;
  const legacyLink = { ...link, returnToChat: true };
  const legacyReturn = { ...returnTo, returnToChat: true };
  views.getState().update('pullRequest', a, previous => ({ ...previous, link: legacyLink }));
  views.getState().update('changes', a, previous => ({ ...previous, returnTo: legacyReturn }));
  views.getState().update('knowledge', a, previous => ({ ...previous, tab: 'plans',
    entry: { section: 'plans', id: 'p1' }, workspaceDetailProjectId: 'project-b' }));
  views.getState().update('ci', a, previous => ({ ...previous, filter: 'failure', query: 'lint', selectedRunId: '9001', loadedCount: 30, workspaceDetail }));
  const issueLink = { sourceDirectory: '/b', url: 'https://github.com/acme/other/issues/37' };
  const issue = { people: 'any', allState: 'closed', query: 'crash', selectedUrl: 'https://github.com/acme/app/issues/37', loadedCount: 60, link: null, workspaceLink: issueLink } as const;
  const allIssues = owner('host-a', '/all-issues');
  const boundIssueLink = { ...issueLink, repositoryIdentity: 'b-binding' };
  views.getState().update('issue', a, () => issue);
  views.getState().update('issue', allIssues, previous => ({ ...previous, link: boundIssueLink }));
  drafts.getState().write(a, 'Unfinished reply', '');
  dom.dispatchEvent(new dom.Event('pagehide'));
  await views.persist.rehydrate(); await drafts.persist.rehydrate();
  expect(read(views.getState(), 'pullRequest', a)).toMatchObject({ people: 'mine', allState: 'closed', query: 'fix', link });
  expect(read(views.getState(), 'pullRequest', a).link).toEqual(link);
  expect(read(views.getState(), 'changes', a).returnTo).toEqual(returnTo);
  expect(read(views.getState(), 'ci', a)).toEqual({ filter: 'failure', query: 'lint', selectedRunId: '9001', loadedCount: 30, workspaceDetail });
  expect(read(views.getState(), 'issue', a)).toEqual(issue);
  expect(read(views.getState(), 'issue', allIssues).link).toEqual(boundIssueLink);
  expect(read(views.getState(), 'issue', owner('host-b', '/a'))).toMatchObject({ selectedUrl: null, workspaceLink: null });
  expect(read(views.getState(), 'knowledge', a)).toMatchObject({ tab: 'plans', entry: { section: 'plans', id: 'p1' }, workspaceDetailProjectId: 'project-b' });
  expect(drafts.getState().drafts[a]?.value).toBe('Unfinished reply');
});

test('a malformed window does not erase valid projects or valid fields', async () => {
  flushDeferredSafeStorage();
  const a = owner('host-a', '/valid');
  dom.localStorage.setItem('openchamber.workspace-views.v1', JSON.stringify({ state: { snapshots: { knowledge: {
    [a]: { tab: 'todos', memoryScope: 42, query: 'old filter', searchOpen: true, memoryQuery: 'old filter', entry: { section: 'todos', id: '1' } },
    invalid: { tab: 'plans' }, '[null,"/other"]': { tab: 'memory' },
  } } }, version: 0 }));
  await views.persist.rehydrate();
  const knowledge = read(views.getState(), 'knowledge', a);
  expect(knowledge).toMatchObject({ tab: 'todos', memoryScope: 'project', entry: { section: 'todos', id: '1' } });
  expect(knowledge).not.toHaveProperty('query');
  expect(knowledge).not.toHaveProperty('searchOpen');
  expect(knowledge).not.toHaveProperty('memoryQuery');
  expect(Object.keys(views.getState().snapshots.knowledge)).toEqual([a]);
});

test('retired branch tabs, split people categories, and Changes returns restore the project PR view without losing reading state', async () => {
  flushDeferredSafeStorage();
  const a = owner('host-a', '/retired-branch');
  const b = owner('host-a', '/ci-project');
  const c = owner('host-a', '/review-project');
  const source = { kind: 'pr', number: 42, sourceRepo: { owner: 'acme', repo: 'app' } };
  const returnTo = {
    workspaceDirectory: '/retired-branch', sourceDirectory: '/retired-branch', tab: 'branch',
    url: 'https://github.com/acme/app/pull/42', repositoryIdentity: 'bound-repository', source, navigation: null,
  };
  dom.localStorage.setItem('openchamber.workspace-views.v1', JSON.stringify({ state: { snapshots: {
    pullRequest: {
      [a]: { tab: 'branch', people: 'created', projectScope: 'all', query: 'retained query', selectedUrl: returnTo.url },
      [b]: { tab: 'ci', people: 'any' },
      [c]: { people: 'reviewRequested', allState: 'merged', mineState: 'closed' },
    },
    ci: { [a]: { filter: 'branch', query: 'build' } },
    changes: {
      [a]: { pullRequest: source, pullRequestIdentity: returnTo.repositoryIdentity, returnTo },
      [b]: { returnTo: { ...returnTo, tab: 'project', showList: true, returnToConversation: true } },
    },
  } }, version: 0 }));
  await views.persist.rehydrate();
  expect(read(views.getState(), 'pullRequest', a)).toMatchObject({ people: 'mine', query: 'retained query', selectedUrl: returnTo.url });
  expect(read(views.getState(), 'pullRequest', b)).toMatchObject({ people: 'any', allState: 'open' });
  expect(read(views.getState(), 'pullRequest', c)).toMatchObject({ people: 'mine', allState: 'open' });
  expect(read(views.getState(), 'pullRequest', c)).not.toHaveProperty('mineState');
  expect(read(views.getState(), 'ci', a)).toMatchObject({ filter: 'branch', query: 'build' });
  expect(read(views.getState(), 'changes', a)).toMatchObject({ pullRequest: source, returnTo: { ...returnTo, tab: 'project' } });
  expect(read(views.getState(), 'changes', b).returnTo?.showList).toBe(true);
  expect(read(views.getState(), 'changes', b).returnTo?.returnToConversation).toBe(true);
});

test('a save acknowledgement keeps newer typing and other drafts', () => {
  drafts.getState().write('note-a', 'First change', 'Original');
  drafts.getState().write('note-b', 'Other draft', 'Other');
  drafts.getState().write('note-a', 'Newer typing', 'Original');
  drafts.getState().acknowledge('note-a', 'First change');
  expect(drafts.getState().drafts['note-a']).toEqual({ base: 'First change', value: 'Newer typing' });
  expect(drafts.getState().drafts['note-b']?.value).toBe('Other draft');
  drafts.getState().acknowledge('note-a', 'Newer typing');
  expect(drafts.getState().drafts['note-a']).toBeUndefined();
});

test('unconfirmed creation survives reload alongside the next input and is never replayed', async () => {
  const key = owner('host-a', '/new-entry');
  drafts.getState().write(key, 'First note', '');
  const ticket = drafts.getState().stageInput(key, 'First note');
  drafts.getState().write(key, 'Second note', '');
  flushDeferredSafeStorage();
  await drafts.persist.rehydrate();
  expect(drafts.getState().drafts[key]?.value).toBe('Second note');
  expect(drafts.getState().pendingInputs[key]).toEqual([{ id: ticket, value: 'First note' }]);
  drafts.getState().restoreInput(key, ticket);
  expect(drafts.getState().drafts[key]?.value).toBe('First note');
  expect(drafts.getState().pendingInputs[key].map(input => input.value)).toEqual(['Second note']);
  const next = drafts.getState().stageInput(key, 'First note');
  drafts.getState().write(key, 'Third note', '');
  drafts.getState().confirmInput(key, next);
  expect(drafts.getState().drafts[key]?.value).toBe('Third note');
  expect(drafts.getState().pendingInputs[key].map(input => input.value)).toEqual(['Second note']);
});

test('late confirmation removes its recovered input without discarding later typing', () => {
  const key = owner('host-a', '/late-add');
  drafts.getState().write(key, 'Confirmed after reopen', '');
  const ticket = drafts.getState().stageInput(key, 'Confirmed after reopen');
  drafts.getState().restoreInput(key, ticket);
  drafts.getState().confirmInput(key, ticket);
  expect(drafts.getState().drafts[key]).toBeUndefined();
  drafts.getState().write(key, 'Original', '');
  const second = drafts.getState().stageInput(key, 'Original');
  drafts.getState().restoreInput(key, second);
  drafts.getState().write(key, 'New typing', '');
  drafts.getState().confirmInput(key, second);
  expect(drafts.getState().drafts[key]?.value).toBe('New typing');
});
