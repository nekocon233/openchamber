import * as React from 'react';
import { toast } from '@/components/ui';
import {
  getCiRunsListKey,
  IDLE_CI_LIST_ENTRY,
  isActiveCiRunStatus,
  pinCiCacheKey,
  useCiRunsStore,
  type CiListEntry,
  type CiListFilterInput,
} from '@/components/views/git/ciRunsStore';
import type { SourceControlAPI, SourceControlReadContext } from '@/lib/api/types';
import { runBackgroundNetworkTask } from '@/lib/background-network';
import { useI18n } from '@/lib/i18n';
import { getRuntimeKey } from '@/lib/runtime-switch';

export type CiProjectResult =
  | 'runs' | 'empty' | 'noBranch' | 'missing' | 'disconnected' | 'gitlab'
  | { kind: 'error'; message: string; retry: () => void }
  | { kind: 'more'; loading: boolean; load: () => void };

export type CiListGroupReader = {
  projectId: string;
  listVisible: boolean;
  reportResult: (projectId: string, result: CiProjectResult | null) => void;
  registerRefresh: (refresh: () => Promise<void>) => () => void;
};

export function useCiProjectResult(group: CiListGroupReader | undefined, result: CiProjectResult | null) {
  const projectId = group?.projectId;
  const report = group?.reportResult;
  React.useLayoutEffect(() => {
    if (!projectId || !report || !result) return;
    report(projectId, result);
    return () => report(projectId, null);
  }, [projectId, report, result]);
}

interface ProjectCiListRead {
  entry: CiListEntry;
  empty: boolean;
  groupResult: CiProjectResult | null;
  hasActiveRuns: boolean;
  refreshFromHost: () => Promise<void>;
  refreshingFromHost: boolean;
}

export function useProjectCiListReads(
  sourceControl: SourceControlAPI,
  context: SourceControlReadContext | null,
  filter: CiListFilterInput,
  showingList: boolean,
  group?: CiListGroupReader,
): ProjectCiListRead {
  const { t } = useI18n();
  const listKey = context ? getCiRunsListKey(context, filter) : null;
  const entry = useCiRunsStore(state => (listKey ? state.lists[listKey] : undefined)) ?? IDLE_CI_LIST_ENTRY;
  const empty = entry.status === 'ready' && entry.items.length === 0 && !entry.hasMore && entry.error === null;
  const hasActiveRuns = showingList && entry.items.some(run => isActiveCiRunStatus(run.status));
  const readingList = group?.listVisible ?? showingList;
  const registerRefresh = group?.registerRefresh;

  const groupResult = React.useMemo<CiProjectResult | null>(() => {
    if (!registerRefresh || !context) return null;
    if (entry.items.length > 0) return 'runs';
    if (entry.error !== null) {
      return {
        kind: 'error', message: entry.error,
        retry: () => void useCiRunsStore.getState().ensureList(sourceControl, context, filter, true),
      };
    }
    if (entry.status !== 'ready' || entry.refreshing) return null;
    if (empty) return 'empty';
    return {
      kind: 'more', loading: entry.loadingMore,
      load: () => void runBackgroundNetworkTask(() => useCiRunsStore.getState().loadMoreList(sourceControl, context, filter)),
    };
  }, [context, empty, entry, filter, registerRefresh, sourceControl]);

  React.useEffect(() => listKey ? pinCiCacheKey(listKey) : undefined, [listKey]);

  const [refreshingFromHost, setRefreshingFromHost] = React.useState(false);
  const refreshPending = React.useRef(false);
  const refreshFromHost = React.useCallback(async () => {
    if (!context || refreshPending.current) return;
    const runtime = getRuntimeKey();
    refreshPending.current = true;
    setRefreshingFromHost(true);
    try {
      await sourceControl.refreshProviderReads(context);
      if (getRuntimeKey() === runtime) {
        await useCiRunsStore.getState().ensureList(sourceControl, context, filter, true);
      }
    } catch (error) {
      if (getRuntimeKey() === runtime) {
        toast.error(t('ciRuns.refreshFailed'), error instanceof Error ? { description: error.message } : undefined);
      }
    } finally {
      refreshPending.current = false;
      setRefreshingFromHost(false);
    }
  }, [context, filter, sourceControl, t]);

  React.useEffect(() => {
    if (!readingList || !context) return undefined;
    let stopped = false;
    let readPending = false;
    const run = (task: () => Promise<void>) => registerRefresh
      ? runBackgroundNetworkTask(async () => { if (!stopped) await task(); })
      : task();
    const read = () => {
      if (readPending) return;
      readPending = true;
      void run(() => useCiRunsStore.getState().ensureList(sourceControl, context, filter, false))
        .finally(() => { readPending = false; });
    };
    const revalidateIfStale = () => {
      if (document.visibilityState === 'visible') read();
    };
    read();
    const unregisterRefresh = registerRefresh?.(() => run(refreshFromHost));
    window.addEventListener('focus', revalidateIfStale);
    document.addEventListener('visibilitychange', revalidateIfStale);
    return () => {
      stopped = true;
      unregisterRefresh?.();
      window.removeEventListener('focus', revalidateIfStale);
      document.removeEventListener('visibilitychange', revalidateIfStale);
    };
  }, [context, filter, readingList, refreshFromHost, registerRefresh, sourceControl]);

  return { entry, empty, groupResult, hasActiveRuns, refreshFromHost, refreshingFromHost };
}
