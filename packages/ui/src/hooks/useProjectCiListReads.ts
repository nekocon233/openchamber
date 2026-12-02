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

export type CiListGroupReader = {
  projectId: string;
  listVisible: boolean;
  reportEmptyProject: (projectId: string, empty: boolean) => void;
  registerRefresh: (refresh: () => Promise<void>) => () => void;
};

interface ProjectCiListRead {
  entry: CiListEntry;
  empty: boolean;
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
  const projectId = group?.projectId;
  const reportEmptyProject = group?.reportEmptyProject;
  const registerRefresh = group?.registerRefresh;

  React.useLayoutEffect(() => {
    if (!projectId || !reportEmptyProject || !empty) return undefined;
    reportEmptyProject(projectId, true);
    return () => reportEmptyProject(projectId, false);
  }, [empty, projectId, reportEmptyProject]);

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

  return { entry, empty, hasActiveRuns, refreshFromHost, refreshingFromHost };
}
