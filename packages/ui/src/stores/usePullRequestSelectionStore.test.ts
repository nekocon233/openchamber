import { beforeEach, describe, expect, test } from 'bun:test';

import { usePullRequestSelectionStore } from './usePullRequestSelectionStore';
import { pullRequestNavigationKey } from './usePullRequestSelectionStore';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { parseGitHubActionsRunLink } from '@/lib/source-control/githubActionsRunLink';
import type { GitHubPullReference, SourceControlReadContext } from '@/lib/api/types';

const source = { kind: 'pr' as const, number: 12, sourceRepo: { owner: 'acme', repo: 'project' } };
const context: SourceControlReadContext = { provider: 'github', instance: 'github.com', accountId: 'account', repositoryId: 'repo', bindingRevision: 1, primaryRemote: 'origin', directory: '/workspace/repo' };
const reference: GitHubPullReference = { kind: 'pull', number: 12, title: 'A pull request', url: 'https://github.com/acme/project/pull/12',
  body: '', bodyTruncated: false, createdAt: null, updatedAt: null, author: null, labels: [], commentCount: 0,
  sourceRepo: { owner: 'acme', repo: 'project', source: 'origin' }, state: 'open', draft: false, head: 'feature', base: 'main', headSha: 'sha', headRepo: null };

beforeEach(() => usePullRequestSelectionStore.getState().resetOpenRequests());

describe('pull request pane requests', () => {
  const opening = { workspaceDirectory: '/workspace/', sourceDirectory: '/other/repo/', url: `${reference.url}/files#diff-1`, failureBehavior: 'manual' as const };

  test('keeps the host workspace separate from the source and takes each click once', () => {
    const store = usePullRequestSelectionStore.getState();
    const selections = store.selections;
    expect(store.requestOpen(opening)).toBe(true);
    const key = pullRequestNavigationKey(getRuntimeKey(), '/workspace');
    const first = usePullRequestSelectionStore.getState().openRequests.get(key);
    expect(first).toMatchObject({ ...opening, workspaceDirectory: '/workspace', sourceDirectory: '/other/repo', runtimeKey: getRuntimeKey() });
    store.requestOpen(opening);
    const second = usePullRequestSelectionStore.getState().openRequests.get(key);
    if (!first || !second) throw new Error('Expected both open requests');
    expect(second).not.toBe(first);
    store.settleOpenRequest(first);
    expect(usePullRequestSelectionStore.getState().openRequests.get(key)).toBe(second);
    store.settleOpenRequest(second);
    expect(usePullRequestSelectionStore.getState().openRequests.has(key)).toBe(false);
    expect(usePullRequestSelectionStore.getState().selections).toBe(selections);
  });

  test('rejects non-GitHub PR links and missing owners without changing another request', () => {
    const store = usePullRequestSelectionStore.getState();
    store.requestOpen(opening);
    const requests = usePullRequestSelectionStore.getState().openRequests;
    for (const url of ['#12', 'https://github.com/acme/project/issues/12', 'https://gitlab.com/acme/project/-/merge_requests/12']) {
      expect(store.requestOpen({ ...opening, url })).toBe(false);
    }
    expect(store.requestOpen({ ...opening, sourceDirectory: '' })).toBe(false);
    expect(usePullRequestSelectionStore.getState().openRequests).toBe(requests);
  });

  test('bounds pending workspaces and reset retires every old request', () => {
    const store = usePullRequestSelectionStore.getState();
    for (let i = 0; i < 101; i += 1) store.requestOpen({ ...opening, workspaceDirectory: `/workspace-${i}` });
    const requests = usePullRequestSelectionStore.getState().openRequests;
    expect(requests.size).toBe(100);
    expect(requests.has(pullRequestNavigationKey(getRuntimeKey(), '/workspace-0'))).toBe(false);
    store.resetOpenRequests();
    expect(usePullRequestSelectionStore.getState().openRequests.size).toBe(0);
  });

  test('queues one-shot CI run navigation requests and clears competing link opens', () => {
    const store = usePullRequestSelectionStore.getState();
    const key = pullRequestNavigationKey(getRuntimeKey(), '/workspace');
    store.requestOpen(opening);
    expect(store.requestCiRun('/workspace/', '/other/repo/', '12345')).toBe(true);
    expect(usePullRequestSelectionStore.getState().openRequests.has(key)).toBe(false);
    const ciReq = usePullRequestSelectionStore.getState().ciOpenRequests.get(key);
    expect(ciReq).toMatchObject({ workspaceDirectory: '/workspace', sourceDirectory: '/other/repo', runId: '12345' });
    expect(store.requestCiRun('/workspace', '/other/repo', 'abc')).toBe(false);
    if (!ciReq) throw new Error('Expected CI run request');
    store.settleCiRunRequest(ciReq);
    expect(usePullRequestSelectionStore.getState().ciOpenRequests.has(key)).toBe(false);
  });

  test('a linked PR can open without losing the CI run the viewer came from', () => {
    const ciRun = parseGitHubActionsRunLink('https://github.com/acme/project/actions/runs/12345');
    if (!ciRun) throw new Error('Expected CI run link');
    const store = usePullRequestSelectionStore.getState();
    const key = pullRequestNavigationKey(getRuntimeKey(), '/workspace');
    store.requestCiRun('/workspace', '/other/repo', ciRun.runId, ciRun.link);
    const preview = usePullRequestSelectionStore.getState().ciOpenRequests.get(key);
    store.requestOpen(opening);
    expect(usePullRequestSelectionStore.getState().ciOpenRequests.get(key)).toBe(preview);
    expect(usePullRequestSelectionStore.getState().openRequests.get(key)?.url).toBe(opening.url);
  });
});

describe('pull request diff requests', () => {
  test('a repeated request is a new one, and a taken one is dropped', () => {
    const store = usePullRequestSelectionStore.getState();
    store.requestDiff('/repo', source);
    const first = usePullRequestSelectionStore.getState().diffRequests.get('/repo');
    store.requestDiff('/repo', source);
    const second = usePullRequestSelectionStore.getState().diffRequests.get('/repo');
    expect(second).toEqual(source);
    expect(second).not.toBe(first);

    // Settling an older request leaves the newer one in place.
    if (!first || !second) throw new Error('Expected both requests');
    store.settleDiffRequest('/repo', first);
    expect(usePullRequestSelectionStore.getState().diffRequests.get('/repo')).toBe(second);
    store.settleDiffRequest('/repo', second);
    expect(usePullRequestSelectionStore.getState().diffRequests.has('/repo')).toBe(false);
  });

  for (const to of ['origin', 'details'] as const) {
    test(`returning to ${to} keeps the exact PR and workspace after Changes consumes the handoff`, () => {
      const store = usePullRequestSelectionStore.getState();
      const runtime = getRuntimeKey();
      store.requestDiff(context.directory, source, { workspaceDirectory: '/workspace', tab: 'project', showList: true, context, reference });
      const request = usePullRequestSelectionStore.getState().diffRequests.get(context.directory);
      const target = usePullRequestSelectionStore.getState().diffReturnTargets.get(pullRequestNavigationKey(runtime, context.directory));
      if (!request || !target) throw new Error('Navigation missing');
      store.settleDiffRequest(context.directory, request);
      expect(usePullRequestSelectionStore.getState().diffReturnTargets.get(pullRequestNavigationKey(runtime, context.directory))).toBe(target);
      expect(store.requestReturn({ ...target, runtimeKey: 'another-runtime' })).toBe(false);
      expect(store.requestReturn(target, to)).toBe(true);
      const destination = usePullRequestSelectionStore.getState().returnRequests.get(pullRequestNavigationKey(runtime, '/workspace'));
      expect(destination).toMatchObject({ reference, context, tab: 'project' });
      if (destination?.tab !== 'project') throw new Error('Expected a project return');
      expect(destination.showList).toBe(to === 'origin' ? true : undefined);
      expect(store.requestReturn(target)).toBe(false);
      store.settleReturnRequest(destination);
      expect(usePullRequestSelectionStore.getState().returnRequests.has(pullRequestNavigationKey(runtime, '/workspace'))).toBe(false);
    });
  }

  test('a later navigation replaces the return target and a plain diff request clears it', () => {
    const store = usePullRequestSelectionStore.getState();
    const key = pullRequestNavigationKey(getRuntimeKey(), context.directory);
    store.requestDiff(context.directory, source, { workspaceDirectory: '/workspace', tab: 'project', context, reference });
    const old = usePullRequestSelectionStore.getState().diffReturnTargets.get(key);
    if (!old) throw new Error('Return target missing');
    store.requestDiff(context.directory, { ...source, number: 13 }, { workspaceDirectory: '/workspace', tab: 'project', context, reference: { ...reference, number: 13 } });
    expect(store.requestReturn(old)).toBe(false);
    expect(usePullRequestSelectionStore.getState().diffReturnTargets.get(key)?.reference.number).toBe(13);
    store.requestDiff(context.directory, source);
    expect(usePullRequestSelectionStore.getState().diffReturnTargets.has(key)).toBe(false);
  });

  test('returning to a conversation consumes its target without opening the PR list', () => {
    const store = usePullRequestSelectionStore.getState();
    const runtime = getRuntimeKey();
    const workspaceDirectory = '/conversation-worktree';
    const diffKey = pullRequestNavigationKey(runtime, context.directory);
    store.requestDiff(context.directory, source, { workspaceDirectory, tab: 'project', showList: true,
      returnToConversation: true, context, reference });
    const target = usePullRequestSelectionStore.getState().diffReturnTargets.get(diffKey);
    if (!target) throw new Error('Conversation target missing');
    expect(store.requestReturn(target, 'conversation')).toBe(true);
    expect(store.requestReturn(target, 'conversation')).toBe(false);
    const state = usePullRequestSelectionStore.getState();
    expect(state.diffReturnTargets.has(diffKey)).toBe(false);
    expect(state.returnRequests.has(pullRequestNavigationKey(runtime, workspaceDirectory))).toBe(false);
  });

  test('linked previews return to their original request and a later explicit open wins', () => {
    const store = usePullRequestSelectionStore.getState();
    const runtime = getRuntimeKey();
    const workspaceKey = pullRequestNavigationKey(runtime, '/workspace');
    store.requestOpen({ workspaceDirectory: '/workspace', sourceDirectory: context.directory, url: reference.url, failureBehavior: 'manual' });
    const opening = usePullRequestSelectionStore.getState().openRequests.get(workspaceKey);
    if (!opening) throw new Error('Missing link request');
    store.settleOpenRequest(opening);
    store.requestDiff(context.directory, source, { workspaceDirectory: '/workspace', tab: 'linked', request: opening, context, reference });
    const target = usePullRequestSelectionStore.getState().diffReturnTargets.get(pullRequestNavigationKey(runtime, context.directory));
    if (!target) throw new Error('Missing linked return target');
    store.requestOpen({ ...opening, url: 'https://github.com/acme/project/pull/13' });
    expect(store.requestReturn(target)).toBe(true);
    expect(usePullRequestSelectionStore.getState().openRequests.has(workspaceKey)).toBe(false);
    expect(usePullRequestSelectionStore.getState().returnRequests.get(workspaceKey)).toMatchObject({ tab: 'linked', request: opening });
    store.requestOpen({ ...opening, url: 'https://github.com/acme/project/pull/14' });
    expect(usePullRequestSelectionStore.getState().returnRequests.has(workspaceKey)).toBe(false);
    store.settleReturnRequest(target);
    expect(usePullRequestSelectionStore.getState().openRequests.get(workspaceKey)?.url).toBe('https://github.com/acme/project/pull/14');
  });

  test('Changes can return to the all-projects list or the exact details in its hosting workspace', () => {
    const store = usePullRequestSelectionStore.getState();
    const runtime = getRuntimeKey();
    const workspaceDirectory = '/hosting-project';
    const changesDirectory = '/source-project';
    const workspaceKey = pullRequestNavigationKey(runtime, workspaceDirectory);
    const request = { workspaceDirectory, sourceDirectory: context.directory, url: reference.url, failureBehavior: 'manual' as const, runtimeKey: runtime };
    const origin = { workspaceDirectory, tab: 'linked' as const, showList: true as const, request, context, reference };
    for (const to of ['origin', 'details'] as const) {
      store.requestDiff(changesDirectory, source, origin);
      const state = usePullRequestSelectionStore.getState();
      const target = state.diffReturnTargets.get(pullRequestNavigationKey(runtime, changesDirectory));
      expect(state.changesRepositories.get(changesDirectory)).toBe(context.directory);
      if (!target) throw new Error('Missing cross-project return target');
      expect(store.requestReturn(target, to)).toBe(true);
      const destination = usePullRequestSelectionStore.getState().returnRequests.get(workspaceKey);
      expect(destination).toMatchObject(to === 'origin' ? { tab: 'project', showList: true } : { tab: 'linked', request });
      if (to === 'details') expect(destination?.showList).toBeUndefined();
    }
    store.clearChangesRepository(changesDirectory);
  });
});
