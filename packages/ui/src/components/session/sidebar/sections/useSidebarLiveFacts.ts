import { type ProjectRef } from '@/lib/projectContextApi';
import React from 'react';
import { useBackgroundShellsStore } from '@/sync/background-shells';
import { useBackgroundImagesStore } from '@/sync/background-images';
import { useGlobalBlockingRequestsStore } from '@/sync/global-blocking-requests';
import { collectOpenTurnSessionIds, useGlobalSessionStatusStore } from '@/sync/global-session-status';
import { usePrWatchStore } from '@/sync/pr-watch';
import { useExtensionWaitsStore } from '@/sync/extension-waits';
import { isSessionUnread } from '@/sync/session-unread';
import { useWorkflowActivityStore } from '@/sync/workflow-activity';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { runBackgroundNetworkTask } from '@/lib/background-network';
import { subscribeOpenchamberEvents } from '@/lib/openchamberEvents';
import { nodeIdOfLocation } from '@/lib/locations/location';
import { sidebarSectionReadsPlans } from '@/lib/sidebarSections';
import { useSidebarMachinePlans, useSidebarPlanKnownProjects } from '@/hooks/useSidebarMachinePlans';
import { EMPTY_SIDEBAR_LIVE_FACTS, type SidebarLiveFacts } from './workFacts';
import type { VisibleSidebarSection } from './sectionMembership';
import { localDayStart } from '../timelineDates';

const EMPTY_IDS: ReadonlySet<string> = new Set();
type BlockingMap = ReturnType<typeof useGlobalBlockingRequestsStore.getState>['bySession'];
const EMPTY_BLOCKING: BlockingMap = new Map();
type PrWatchMap = ReturnType<typeof usePrWatchStore.getState>['bySession'];
const EMPTY_PR_WATCHES: PrWatchMap = new Map();
type ExtensionWaitMap = ReturnType<typeof useExtensionWaitsStore.getState>['bySession'];
const EMPTY_EXTENSION_WAITS: ExtensionWaitMap = new Map();

const selectTurnOutcomeKey = (state: ReturnType<typeof useGlobalSessionsStore.getState>): string => {
  const unread: string[] = [];
  const failed: string[] = [];
  for (const session of state.entityById.values()) {
    if (session.parentID || session.time.archived !== undefined) continue;
    if (isSessionUnread(session)) unread.push(session.id);
    if (session.outcome === 'failed') failed.push(session.id);
  }
  return `${unread.sort().join(',')}|${failed.sort().join(',')}`;
};

export const useSidebarLiveFacts = (enabled: boolean): SidebarLiveFacts => {
  const activeIds = useGlobalSessionStatusStore((state) => (enabled ? state.activeSessionIds : EMPTY_IDS));
  const workflowIds = useWorkflowActivityStore((state) => (enabled ? state.runningSessionIds : EMPTY_IDS));
  const shellIds = useBackgroundShellsStore((state) => (enabled ? state.sessionIds : EMPTY_IDS));
  const imageIds = useBackgroundImagesStore((state) => (enabled ? state.sessionIds : EMPTY_IDS));
  const prWatches = usePrWatchStore((state) => (enabled ? state.bySession : EMPTY_PR_WATCHES));
  const extensionWaits = useExtensionWaitsStore((state) => (enabled ? state.bySession : EMPTY_EXTENSION_WAITS));
  const blocking = useGlobalBlockingRequestsStore((state) => (enabled ? state.bySession : EMPTY_BLOCKING));
  const outcomeKey = useGlobalSessionsStore(React.useCallback((state) => (enabled ? selectTurnOutcomeKey(state) : ''), [enabled]));
  return React.useMemo(() => {
    if (!enabled) return EMPTY_SIDEBAR_LIVE_FACTS;
    const [unread = '', failed = ''] = outcomeKey.split('|');
    const openTurnIds = collectOpenTurnSessionIds(activeIds, [workflowIds, shellIds, imageIds, prWatches.keys(), extensionWaits.keys()]);
    return {
      activeIds: openTurnIds,
      blockingIds: new Set([...blocking].flatMap(([sessionId, pending]) => (
        pending.permissions.length + pending.forms.length + pending.pages.length > 0 ? [sessionId] : []
      ))),
      unreadIds: new Set(unread ? unread.split(',').filter((sessionId) => !openTurnIds.has(sessionId)) : []),
      failedIds: new Set(failed ? failed.split(',') : []),
    };
  }, [activeIds, blocking, enabled, extensionWaits, imageIds, outcomeKey, prWatches, shellIds, workflowIds]);
};

type SidebarClock = { hourStart: number; dayStart: number };

export const readSidebarClock = (current: SidebarClock | null, nowMs = Date.now()): SidebarClock => {
  const date = new Date(nowMs);
  date.setMinutes(0, 0, 0);
  const next = { hourStart: date.getTime(), dayStart: localDayStart(nowMs) };
  return current && current.hourStart === next.hourStart && current.dayStart === next.dayStart ? current : next;
};

export const useSidebarClocks = (visible: boolean, timeGrouping: boolean, activityFilters: boolean) => {
  const active = visible && (timeGrouping || activityFilters);
  const [clock, setClock] = React.useState(() => readSidebarClock(null));
  React.useEffect(() => {
    if (!active) return;
    const check = (): void => setClock((current) => readSidebarClock(current));
    check();
    const timer = window.setInterval(check, 60_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return {
    activityFilterNow: activityFilters ? clock.hourStart : 0,
    timelineTodayStart: timeGrouping ? clock.dayStart : 0,
  };
};

const EMPTY_PLAN_SESSIONS: ReadonlySet<string> = new Set();

export const useSidebarPlanSessions = (enabled: boolean): ReadonlySet<string> => {
  const plans = useProjectContextStore((state) => (enabled ? state.entry.plans : null));
  const needsRead = useProjectContextStore((state) => enabled && !state.entry.plansLoaded && !state.entry.loading && !state.entry.error);
  React.useEffect(() => {
    if (!enabled) return;
    const read = (force: boolean): void => {
      void runBackgroundNetworkTask(() => useProjectContextStore.getState().load({ force }));
    };
    if (needsRead) read(true);
    return subscribeOpenchamberEvents((event) => {
      if (event.type === 'project-context-changed') read(true);
    });
  }, [enabled, needsRead]);
  return React.useMemo(() => (
    plans ? new Set(plans.flatMap((plan) => (plan.session ? [plan.session.sessionId] : []))) : EMPTY_PLAN_SESSIONS
  ), [plans]);
};

const NO_PLAN_PROJECTS: readonly ProjectRef[] = [];

export const useSidebarSectionPlans = (
  visible: boolean,
  sections: readonly VisibleSidebarSection[],
  projects: readonly ProjectRef[],
) => {
  const planProjectIds = React.useMemo(() => {
    if (!visible) return null;
    const ids = new Set<string>();
    for (const section of sections) {
      if (section.kind !== 'custom' || section.section.grouping !== 'time' || !sidebarSectionReadsPlans(section.section.filter)) continue;
      const named = section.section.filter.projectIds;
      if (named.length === 0) return 'all';
      named.forEach((id) => ids.add(id));
    }
    return ids.size > 0 ? ids : null;
  }, [visible, sections]);
  const planProjects = React.useMemo(() => {
    if (!planProjectIds) return NO_PLAN_PROJECTS;
    return projects.filter((project) => planProjectIds === 'all' || planProjectIds.has(project.id));
  }, [planProjectIds, projects]);
  const localPlanProjects = React.useMemo(() => planProjects.filter((project) => nodeIdOfLocation(project.path) === null), [planProjects]);
  const planSessionIds = useSidebarPlanSessions(localPlanProjects.length > 0);
  const planKnownProjectIds = useSidebarPlanKnownProjects(localPlanProjects);
  const machinePlans = useSidebarMachinePlans(planProjects);
  return { planSessionIds, planKnownProjectIds, machinePlans };
};
