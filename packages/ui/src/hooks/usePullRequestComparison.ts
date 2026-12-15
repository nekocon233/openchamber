import { useCallback, useEffect, useRef, useState } from 'react';
import type { PullRequestSource } from '@/lib/diff/pullRequestDiff';
import type { ChangeRequest, ChangeRequestContext, SourceControlReadContext } from '@/lib/source-control/types';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';
import { mergeIncompleteSourceControlPage, sourceControlReadContextParts } from '@/lib/source-control/identity';
import type { PageResult } from '@/lib/source-control/types';
import { useI18n } from '@/lib/i18n';
import { changeRequestCopy } from '@/lib/source-control/changeRequestCopy';
import { useChangeRequestDiffServing, useChangeRequestTerm, useSourceControlProvider, useSourceControlProviderServing } from '@/lib/source-control/providers/registry';
import { peopleQualifierIn, stateQualifierIn } from '@/components/references/referencePickerItems';
import { useRepositoryHost } from '@/components/references/referenceSources';
import { useGitStore } from '@/stores/useGitStore';
import { getPullRequestRequestAuthority, usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { getSourceControlAuthKey, getSourceControlReadContextAuthState, useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';
import {
  getFreshestSourceControlStatusForBranch,
  getSourceControlStatusKey,
  useGitHubPrStatusStore,
} from '@/stores/useGitHubPrStatusStore';
import {
  DEFAULT_PULL_REQUEST_FILTER, filterPullRequests, pullRequestListState, type PullRequestFilter,
} from '@/components/views/git/pullRequestFilter';
import { useRuntimeAPIs } from './useRuntimeAPIs';
import { useDebouncedValue } from './useDebouncedValue';
import { useWorkspaceViewState } from './useWorkspaceViewState';
import { useWorkspaceViewStateStore, workspaceRepositoryIdentity, workspaceViewKey } from '@/stores/useWorkspaceViewStateStore';
import { joinProjectPath } from '@/lib/source-control/projectPath';

type PullRequestList =
  | { key: string; status: 'loading' }
  | {
    key: string;
    status: 'ready';
    prs: ChangeRequest[];
    page: number;
    hasMore: boolean;
    error: string | null;
    /** Projects (an upstream beside a fork) whose pull requests could not be read this time. */
    incompleteProjectIds: string[];
  }
  | { key: string; status: 'error'; message: string };
const NO_PULL_REQUESTS: ChangeRequest[] = [];
const NO_PROJECT_IDS: string[] = [];

type ReadyList = Extract<PullRequestList, { status: 'ready' }>;

// Lists already read, shared by every comparison surface (Changes, Walkthrough,
// mobile Changes): reopening one shows the last list at once, and one older
// than this is read again in the background, replaced when the answer lands.
const LIST_FRESH_MS = 60_000;
const MAX_SHARED_LISTS = 30;
const sharedLists = new Map<string, { list: ReadyList; readAt: number }>();
/** Forgets every shared list; for scenarios that must start from nothing. */
export const forgetSharedPullRequestLists = () => sharedLists.clear();
const rememberList = (list: ReadyList) => {
  sharedLists.delete(list.key);
  sharedLists.set(list.key, { list, readAt: Date.now() });
  while (sharedLists.size > MAX_SHARED_LISTS) sharedLists.delete(sharedLists.keys().next().value ?? '');
};

const sourceOf = (pr: ChangeRequest): PullRequestSource => ({
  kind: 'pr', number: pr.number, sourceRepo: { owner: pr.project.owner, repo: pr.project.name },
});

const pullRequestKey = (pr: ChangeRequest) => `${joinProjectPath(pr.project.owner, pr.project.name)}#${pr.number}`;

/**
 * Folds one page of pull requests into what the picker already shows. A
 * project the server could not read keeps the records it showed before rather
 * than reading as having none; the page still says which ones failed.
 */
export const mergePullRequestPage = (
  shown: ChangeRequest[],
  result: PageResult<ChangeRequest>,
  appending: boolean,
) => {
  const items = mergeIncompleteSourceControlPage(shown, result);
  const merged = new Map([...(appending ? shown : []), ...items].map((pr) => [pullRequestKey(pr), pr]));
  return { prs: [...merged.values()], incompleteProjectIds: result.incompleteProjectIds ?? [] };
};

/**
 * Lists and remembers the pull request a comparison reviews. Every read goes
 * through the checkout's bound GitHub or GitLab context, so the list and the branch's
 * own pull request come from the account and repository the binding grants,
 * never from whichever account happens to be active.
 */
export function usePullRequestComparison(
  directory: string | null,
  branch: string | null,
  readContext: SourceControlReadContext | null,
  enabled: boolean,
  preferredSource?: PullRequestSource,
) {
  const { sourceControl } = useRuntimeAPIs();
  const { t } = useI18n();
  const runtimeKey = useGitStore((state) => state.runtimeKey);
  // The server publishes change request diffs for the providers it serves.
  // Until its provider list is held that is unknown: the picker waits as if
  // loading instead of reading the host as not connected.
  const serving = useSourceControlProviderServing(readContext?.provider);
  const providersUnknown = readContext !== null && serving === 'unknown';
  // A served host may list its change requests and still not serve their diff.
  const diffServing = useChangeRequestDiffServing(readContext?.provider);
  const diffUnavailable = serving === 'served' && diffServing === 'not-served';
  const latestContext = serving === 'served' ? readContext : null;
  const contextKey = latestContext ? JSON.stringify(sourceControlReadContextParts(latestContext)) : '';
  // Callers may hand over a fresh object each render; effects and callbacks key
  // on `contextKey` and read the object through this ref.
  const contextRef = useRef(latestContext);
  contextRef.current = latestContext;
  const context = latestContext;
  // Known even with no working account, so the messages name the right host.
  const hostProvider = useRepositoryHost(directory)?.provider;
  const provider = context?.provider ?? hostProvider ?? null;
  const { advancedSearch } = useSourceControlProvider(provider).features;
  const changeRequestTerm = useChangeRequestTerm(provider);
  // A rebind to another repository must not carry a selection across.
  const identity = context ? workspaceRepositoryIdentity(context) : null;
  const selectionKey = JSON.stringify([runtimeKey, directory, branch, identity]);
  const selection = usePullRequestSelectionStore((state) => context ? state.selections.get(selectionKey) ?? null : null);
  const [savedSource, setSavedSource] = useWorkspaceViewState('changes', directory && context ? selectionKey : null, 'pullRequest');
  const selectedSource = selection?.source ?? savedSource;
  const selectSource = usePullRequestSelectionStore((state) => state.select);
  const persistSelection = useCallback((source: PullRequestSource) => {
    const context = contextRef.current;
    if (!context || !source.sourceRepo || !directory || context.directory !== directory || workspaceRepositoryIdentity(context) !== identity) return;
    const next = { ...source, sourceRepo: source.sourceRepo };
    const same = (previous: typeof next | null) => previous?.number === next.number
      && previous.sourceRepo.owner === next.sourceRepo.owner && previous.sourceRepo.repo === next.sourceRepo.repo;
    setSavedSource(previous => same(previous) ? previous : next);
    const owner = workspaceViewKey(runtimeKey, directory, 'pr-navigation');
    const authority = workspaceRepositoryIdentity(context);
    if (owner) useWorkspaceViewStateStore.getState().update('changes', owner, previous =>
      previous.pullRequestIdentity === authority && same(previous.pullRequest) ? previous
        : { ...previous, pullRequest: next, pullRequestIdentity: authority });
  }, [directory, identity, runtimeKey, setSavedSource]);
  const saveSelection = useCallback((key: string, source: PullRequestSource) => {
    selectSource(key, source);
    if (key === selectionKey) persistSelection(source);
  }, [persistSelection, selectSource, selectionKey]);
  const acceptHandoff = usePullRequestSelectionStore((state) => state.acceptHandoff);
  const requestedAuthority = preferredSource ? getPullRequestRequestAuthority(preferredSource) : undefined;
  const unresolved = preferredSource && requestedAuthority?.identity === null && requestedAuthority.runtimeKey === runtimeKey;
  const preferred = preferredSource && context && (!requestedAuthority || (requestedAuthority.runtimeKey === runtimeKey
    && requestedAuthority.identity === identity)) ? preferredSource : undefined;
  const pendingPreference = preferred && selection?.handoff !== preferred ? preferred : null;
  const [query, setQuery] = useState('');
  const search = useDebouncedValue(query, 350).trim();
  const [filterEntry, setFilterEntry] = useState({ selectionKey, filter: DEFAULT_PULL_REQUEST_FILTER });
  const filter = filterEntry.selectionKey === selectionKey ? filterEntry.filter : DEFAULT_PULL_REQUEST_FILTER;
  const setFilter = useCallback((next: PullRequestFilter) => setFilterEntry({ selectionKey, filter: next }), [selectionKey]);
  const stateQualifier = advancedSearch ? stateQualifierIn(search) : null;
  const peopleQualifier = advancedSearch ? peopleQualifierIn(search) : null;
  const state = pullRequestListState(filter.status);
  const people = peopleQualifier ? 'any' : filter.people;
  const key = JSON.stringify([selectionKey, search, contextKey, state, people, filter.labels]);
  const [list, setList] = useState<PullRequestList | null>(() => sharedLists.get(key)?.list ?? null);
  const listRef = useRef(list);
  listRef.current = list;
  const [loadingMore, setLoadingMore] = useState(false);
  const requestId = useRef(0);
  const owner = useRef({ key, enabled });
  owner.current = { key, enabled };
  const authEntry = useSourceControlAuthStore((state) => context ? state.entries[getSourceControlAuthKey(context)] : undefined);
  const auth = context ? getSourceControlReadContextAuthState(authEntry, context) : { authChecked: false, connected: false };
  const ensurePrStatusEntry = useGitHubPrStatusStore((state) => state.ensureEntry);
  const setPrStatusParams = useGitHubPrStatusStore((state) => state.setParams);
  const refreshPrStatusTargets = useGitHubPrStatusStore((state) => state.refreshTargets);
  const branchStatus = useGitHubPrStatusStore((state) => context && branch
    ? getFreshestSourceControlStatusForBranch(state.entries, context, branch) : null);

  // Ask for this branch's own pull request through the same bound context.
  // The status store dedupes by signature and throttles by TTL.
  useEffect(() => {
    const context = contextRef.current;
    if (!enabled || !context || !branch || selectedSource || unresolved || !auth.authChecked || !auth.connected) return;
    const statusKey = getSourceControlStatusKey(context, branch);
    ensurePrStatusEntry(statusKey);
    setPrStatusParams(statusKey, {
      directory: context.directory,
      branch,
      remoteName: context.primaryRemote,
      canShow: true,
      identity: context,
      readContext: context,
      sourceControl,
      authChecked: auth.authChecked,
      connected: auth.connected,
    });
    void refreshPrStatusTargets([{ context, branch }]);
  }, [auth.authChecked, auth.connected, branch, contextKey, enabled, ensurePrStatusEntry, refreshPrStatusTargets, selectedSource, setPrStatusParams, sourceControl, unresolved]);

  const branchPr = branchStatus?.changeRequest ?? branchStatus?.pr ?? null;
  const branchProject = branchStatus?.project ?? null;
  useEffect(() => {
    if (!enabled || !auth.connected || !branchPr || !branchProject || selectedSource || unresolved || usePullRequestSelectionStore.getState().selections.has(selectionKey)) return;
    saveSelection(selectionKey, { kind: 'pr', number: branchPr.number,
      sourceRepo: { owner: branchProject.owner, repo: branchProject.name } });
  }, [auth.connected, branchPr, branchProject, enabled, saveSelection, selectedSource, selectionKey, unresolved]);

  useEffect(() => {
    if (enabled && unresolved && preferredSource && requestedAuthority && context) {
      usePullRequestSelectionStore.getState().bindDiffRequest(requestedAuthority.directory, preferredSource, context);
    }
  }, [context, enabled, preferredSource, requestedAuthority, unresolved]);

  useEffect(() => {
    if (preferred) {
      acceptHandoff(selectionKey, preferred);
      persistSelection(preferred);
    }
  }, [acceptHandoff, persistSelection, preferred, selectionKey]);

  const refresh = useCallback(async (previous?: ReadyList) => {
    if (!directory || !enabled || providersUnknown || owner.current.key !== key || !owner.current.enabled) return;
    const id = ++requestId.current;
    const runtime = getRuntimeKey();
    const shownList = listRef.current;
    const shownReady = shownList?.key === key && shownList.status === 'ready' ? shownList : null;
    const shown = previous?.prs ?? shownReady?.prs ?? NO_PULL_REQUESTS;
    if (previous) setLoadingMore(true);
    else {
      setLoadingMore(false);
      // A list already on screen stays while it is read again.
      if (!shownReady) setList({ key, status: 'loading' });
    }
    try {
      const context = contextRef.current;
      if (!sourceControl) throw new Error(t(changeRequestCopy('session.githubPrPicker.error.runtimeUnavailable', changeRequestTerm)));
      if (!context || !auth.connected) throw new Error(t(changeRequestCopy('session.githubPrPicker.empty.notConnected', changeRequestTerm)));
      const page = previous ? previous.page + 1 : 1;
      const result = await sourceControl.changeRequestsList(context, {
        page, query: search || undefined, state, people, labels: filter.labels.length > 0 ? [...filter.labels] : undefined,
      });
      if (requestId.current !== id || getRuntimeKey() !== runtime || owner.current.key !== key || !owner.current.enabled) return;
      const merged = mergePullRequestPage(shown, result, Boolean(previous));
      const ready: ReadyList = { key, status: 'ready', ...merged, page, hasMore: result.hasMore, error: null };
      rememberList(ready);
      setList(ready);
    } catch (error) {
      if (requestId.current === id && getRuntimeKey() === runtime && owner.current.key === key && owner.current.enabled) {
        const message = error instanceof Error ? error.message : t(changeRequestCopy('session.githubPrPicker.toast.loadMoreFailed', changeRequestTerm));
        setList(previous ? { ...previous, error: message } : { key, status: 'error', message });
      }
    } finally {
      if (requestId.current === id) setLoadingMore(false);
    }
  }, [auth.connected, changeRequestTerm, directory, enabled, filter.labels, key, people, providersUnknown, search, sourceControl, state, t]);

  // Shows a list another surface read, and reads again only what is stale.
  const revalidate = useCallback(() => {
    const shared = sharedLists.get(key);
    if (shared && listRef.current !== shared.list) setList(shared.list);
    if (shared && Date.now() - shared.readAt < LIST_FRESH_MS) return Promise.resolve();
    return refresh();
  }, [key, refresh]);

  useEffect(() => {
    if (listRef.current?.key !== key || listRef.current.status !== 'ready' || sharedLists.has(key)) void revalidate();
    return () => {
      requestId.current += 1;
      setLoadingMore(false);
    };
  }, [key, revalidate]);
  const current = list?.key === key ? list : null;
  const prs = current?.status === 'ready' ? current.prs : NO_PULL_REQUESTS;
  return {
    enabled,
    readContext: context,
    /** The host the change requests come from, for wording and numbering. */
    provider,
    /** The host lists its change requests but does not serve their diff: nothing to compare or walk through. */
    diffUnavailable,
    // A chosen pull request waits too: nothing can read it before its provider is known to be served.
    selectedSource: providersUnknown ? null : pendingPreference ?? selectedSource,
    prs,
    visiblePrs: filterPullRequests(prs, filter, stateQualifier !== null),
    query, setQuery,
    filter, setFilter, stateQualifier, peopleQualifier,
    loading: enabled && (providersUnknown || !current || current.status === 'loading' || search !== query.trim()),
    loadingMore,
    hasMore: current?.status === 'ready' && current.hasMore,
    /** Projects whose pull requests failed to load; non-empty means the list is partial. */
    incompleteProjectIds: current?.status === 'ready' ? current.incompleteProjectIds : NO_PROJECT_IDS,
    error: current?.status === 'error' ? current.message : current?.status === 'ready' ? current.error : null,
    /** Reads the list again now: retry and refresh buttons. */
    refresh: () => refresh(),
    /** Opening the picker: shows what is known and reads again only when stale. */
    revalidate,
    loadMore: () => current?.status === 'ready' && current.hasMore && !loadingMore ? refresh(current) : Promise.resolve(),
    select: (pr: ChangeRequest) => saveSelection(selectionKey, sourceOf(pr)),
  };
}

export function usePullRequestAtComparedHead(
  context: SourceControlReadContext,
  { owner, repo, number, headSha }: { owner: string; repo: string; number: number; headSha: string },
  listed: ChangeRequest | undefined,
) {
  const { sourceControl } = useRuntimeAPIs();
  const [lookup, setLookup] = useState<ChangeRequestContext | null>(null);
  useEffect(() => {
    if (listed) return;
    const isCurrent = captureRuntimeInstance();
    let mounted = true;
    void sourceControl.changeRequestContext(context, number, { project: { owner, name: repo } }).then((result) => {
      if (mounted && isCurrent()) setLookup(result);
    }).catch(() => {});
    return () => { mounted = false; };
  }, [context, listed, number, owner, repo, sourceControl]);

  const pull = listed ?? lookup?.changeRequest;
  if (!pull || pull.state !== 'open' || pull.draft || pull.headSha !== headSha
      || pull.number !== number || pull.project.owner !== owner || pull.project.name !== repo) return null;
  return { pull, stack: lookup?.stack };
}
