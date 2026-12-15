import { useMemo } from 'react';
import type { Session, SessionStatus } from '@/lib/opencode/model';
import type { SyncEvent } from '@/lib/opencode/events';
import { normalizeProjectPath } from '@/lib/projectResolution';
import {
  applySessionOrderingMutations,
  reconcileSessionActivitySnapshot,
  type SessionOrderingMutation,
} from './session-ordering';
import {
  applySessionActivityTimingMutations,
  reconcileSessionActivityTiming,
  type SessionActivityTimingMutation,
} from './session-activity-timing';
import { countSyncPerformance } from './performance-diagnostics';
import { useBackgroundShellsStore } from './background-shells';
import { useBackgroundImagesStore } from './background-images';
import { useSessionBackgroundTasksStore } from './session-background-tasks';
import { useWorkflowActivityStore } from './workflow-activity';
import { usePrWatchStore } from './pr-watch';
import { useExtensionWaitsStore } from './extension-waits';
import type {
  ResolvedStatusType,
  GlobalSessionStatusEntry,
  ObservedOutcome,
  SessionParentResolver,
  SessionTurnActivity,
} from './session-turn-activity';
import {
  EMPTY_ACTIVE_SESSION_IDS,
  useGlobalSessionStatusStore,
  resolveSessionParentId,
  forEachAncestorId,
  hasActiveSubagent,
} from './session-turn-activity';

// Shared live busy/retry index for every directory. Events update it
// incrementally and authoritative directory snapshots reconcile it, so each
// sidebar row can subscribe to one leaf instead of every child store.
//
// Only non-idle entries are kept; absence alone does not prove idle. Entries
// carry their directory so a polled per-directory snapshot can authoritatively
// replace that directory's slice (the server omits idle sessions from
// snapshots). Recent idle resolutions are retained as bounded tombstones so
// delayed child-store publications cannot revive stale activity.

const OPTIMISTIC_STATUS_GRACE_MS = 10_000;
const MAX_STATUS_HISTORY_ENTRIES = 2_000;
const MAX_OBSERVED_ENTRIES = 2_000;

useGlobalSessionStatusStore.subscribe(() => countSyncPerformance('globalStatusPublications'));

type SessionStatusTransitionListener = (sessionId: string, activeSessionIds: ReadonlySet<string>) => void;
const transitionListeners = new Set<SessionStatusTransitionListener>();

export const subscribeSessionStatusTransitions = (listener: SessionStatusTransitionListener): (() => void) => {
  transitionListeners.add(listener);
  return () => { transitionListeners.delete(listener); };
};

export const collectSessionAndAncestorIds = (
  sessionId: string,
  resolveParentId: SessionParentResolver = resolveSessionParentId,
): string[] => {
  const ids = [sessionId];
  forEachAncestorId(sessionId, (ancestorId) => {
    ids.push(ancestorId);
  }, resolveParentId);
  return ids;
};

const hasDescendantIn = (
  sessionId: string,
  candidateIds: Iterable<string>,
  resolveParentId: SessionParentResolver = resolveSessionParentId,
): boolean => {
  for (const candidateId of candidateIds) {
    if (candidateId === sessionId) continue;
    let found = false;
    forEachAncestorId(candidateId, (ancestorId) => {
      if (ancestorId === sessionId) found = true;
    }, resolveParentId);
    if (found) return true;
  }
  return false;
};

const hasSelfOrDescendant = (
  sessionId: string,
  candidates: ReadonlySet<string> | ReadonlyMap<string, unknown>,
  resolveParentId: SessionParentResolver = resolveSessionParentId,
): boolean => (
  candidates.size > 0 && (candidates.has(sessionId) || hasDescendantIn(sessionId, candidates.keys(), resolveParentId))
);

const withBackgroundWork = (
  activeSessionIds: ReadonlySet<string>,
  shellSessionIds: ReadonlySet<string> = useBackgroundShellsStore.getState().sessionIds,
  tasksBySession: ReadonlyMap<string, unknown> = useSessionBackgroundTasksStore.getState().tasksBySession,
): ReadonlySet<string> => {
  let extended: Set<string> | null = null;
  const add = (sessionId: string): void => {
    if (activeSessionIds.has(sessionId)) return;
    extended ??= new Set(activeSessionIds);
    extended.add(sessionId);
  };
  const addWithAncestors = (sessionId: string): void => {
    add(sessionId);
    forEachAncestorId(sessionId, add);
  };
  for (const activeId of activeSessionIds) forEachAncestorId(activeId, add);
  for (const sessionId of useWorkflowActivityStore.getState().runningSessionIds) addWithAncestors(sessionId);
  for (const sessionId of shellSessionIds) addWithAncestors(sessionId);
  for (const sessionId of useBackgroundImagesStore.getState().sessionIds) addWithAncestors(sessionId);
  for (const sessionId of tasksBySession.keys()) addWithAncestors(sessionId);
  for (const sessionId of usePrWatchStore.getState().bySession.keys()) addWithAncestors(sessionId);
  for (const sessionId of useExtensionWaitsStore.getState().bySession.keys()) addWithAncestors(sessionId);
  return extended ?? activeSessionIds;
};

export const getOpenTurnSessionIds = (
  activeSessionIds: ReadonlySet<string> = useGlobalSessionStatusStore.getState().activeSessionIds,
  shellSessionIds: ReadonlySet<string> = useBackgroundShellsStore.getState().sessionIds,
  tasksBySession: ReadonlyMap<string, unknown> = useSessionBackgroundTasksStore.getState().tasksBySession,
): ReadonlySet<string> => withBackgroundWork(activeSessionIds, shellSessionIds, tasksBySession);

export const hasBackgroundWork = (sessionId: string, activeSessionIds: ReadonlySet<string>): boolean => (
  hasActiveSubagent(sessionId, activeSessionIds)
  || hasSelfOrDescendant(sessionId, useWorkflowActivityStore.getState().runningSessionIds)
  || hasSelfOrDescendant(sessionId, useBackgroundShellsStore.getState().sessionIds)
  || hasSelfOrDescendant(sessionId, useBackgroundImagesStore.getState().sessionIds)
  || hasSelfOrDescendant(sessionId, useSessionBackgroundTasksStore.getState().tasksBySession)
  || hasSelfOrDescendant(sessionId, usePrWatchStore.getState().bySession)
  || hasSelfOrDescendant(sessionId, useExtensionWaitsStore.getState().bySession)
);

const turnStaysOpen = (sessionId: string, activeSessionIds: ReadonlySet<string>): boolean => (
  activeSessionIds.has(sessionId) || hasBackgroundWork(sessionId, activeSessionIds)
);

export const resolveSessionTurnActivity = (
  status: 'running' | 'subagent' | null,
  workflowRunning: boolean,
  waitingOnShell: boolean,
  waitingOnPullRequest = false,
  waitingOnImage = false,
  waitingOnExtension = false,
  waitingOnTasks = false,
): SessionTurnActivity | null => {
  if (status === 'running') return status;
  if (workflowRunning) return 'workflow';
  if (status) return status;
  if (waitingOnShell) return 'shell';
  if (waitingOnTasks) return 'tasks';
  if (waitingOnImage) return 'image';
  if (waitingOnPullRequest) return 'pullRequest';
  return waitingOnExtension ? 'extensionWait' : null;
};
export const useSessionTurnActivity = (sessionId: string): SessionTurnActivity | null => {
  const status = useGlobalSessionStatusStore((state): 'running' | 'subagent' | null => {
    if (state.activeSessionIds.has(sessionId)) return 'running';
    return hasActiveSubagent(sessionId, state.activeSessionIds) ? 'subagent' : null;
  });
  const workflowRunning = useWorkflowActivityStore((state) => (
    status === 'running' ? false : hasSelfOrDescendant(sessionId, state.runningSessionIds)
  ));
  const skipLower = status !== null || workflowRunning;
  const waitingOnShell = useBackgroundShellsStore((state) => (
    skipLower ? false : hasSelfOrDescendant(sessionId, state.sessionIds)
  ));
  const waitingOnTasks = useSessionBackgroundTasksStore((state) => (
    skipLower || waitingOnShell ? false : hasSelfOrDescendant(sessionId, state.tasksBySession)
  ));
  const waitingOnImage = useBackgroundImagesStore((state) => (
    skipLower || waitingOnShell || waitingOnTasks ? false : hasSelfOrDescendant(sessionId, state.sessionIds)
  ));
  const waitingOnPullRequest = usePrWatchStore((state) => (
    skipLower || waitingOnShell || waitingOnTasks || waitingOnImage ? false : hasSelfOrDescendant(sessionId, state.bySession)
  ));
  const waitingOnExtension = useExtensionWaitsStore((state) => (
    skipLower || waitingOnShell || waitingOnTasks || waitingOnImage || waitingOnPullRequest
      ? false
      : hasSelfOrDescendant(sessionId, state.bySession)
  ));
  return resolveSessionTurnActivity(
    status,
    workflowRunning,
    waitingOnShell,
    waitingOnPullRequest,
    waitingOnImage,
    waitingOnExtension,
    waitingOnTasks,
  );
};

/** The first of the sessions `useSessionTurnActivity` reads as working, or null. */
export const useFirstSessionWithOpenTurn = (sessionIds: readonly string[]): string | null => {
  const inTurn = useGlobalSessionStatusStore((state) => (
    sessionIds.find((id) => state.activeSessionIds.has(id) || hasActiveSubagent(id, state.activeSessionIds)) ?? null
  ));
  const inWorkflow = useWorkflowActivityStore((state) => (
    inTurn ? null : sessionIds.find((id) => hasSelfOrDescendant(id, state.runningSessionIds)) ?? null
  ));
  const onShell = useBackgroundShellsStore((state) => (
    inTurn || inWorkflow ? null : sessionIds.find((id) => hasSelfOrDescendant(id, state.sessionIds)) ?? null
  ));
  const onTasks = useSessionBackgroundTasksStore((state) => (
    inTurn || inWorkflow || onShell ? null : sessionIds.find((id) => hasSelfOrDescendant(id, state.tasksBySession)) ?? null
  ));
  const onImage = useBackgroundImagesStore((state) => (
    inTurn || inWorkflow || onShell || onTasks ? null : sessionIds.find((id) => hasSelfOrDescendant(id, state.sessionIds)) ?? null
  ));
  const onPullRequest = usePrWatchStore((state) => (
    inTurn || inWorkflow || onShell || onTasks || onImage ? null : sessionIds.find((id) => hasSelfOrDescendant(id, state.bySession)) ?? null
  ));
  const onExtension = useExtensionWaitsStore((state) => (
    inTurn || inWorkflow || onShell || onTasks || onImage || onPullRequest
      ? null
      : sessionIds.find((id) => hasSelfOrDescendant(id, state.bySession)) ?? null
  ));
  return inTurn ?? inWorkflow ?? onShell ?? onTasks ?? onImage ?? onPullRequest ?? onExtension;
};

const joinMatching = (sessionIds: readonly string[], match: (sessionId: string) => boolean): string => {
  let result = '';
  for (const sessionId of sessionIds) {
    if (!match(sessionId)) continue;
    result = result ? `${result}\n${sessionId}` : sessionId;
  }
  return result;
};

const EMPTY_BACKGROUND_WORK_IDS: ReadonlySet<string> = new Set();

export const useBackgroundWorkSessionIds = (sessionIds: readonly string[]): ReadonlySet<string> => {
  const withSubagent = useGlobalSessionStatusStore((state) => (
    joinMatching(sessionIds, (id) => hasActiveSubagent(id, state.activeSessionIds))
  ));
  const withWorkflow = useWorkflowActivityStore((state) => (
    joinMatching(sessionIds, (id) => hasSelfOrDescendant(id, state.runningSessionIds))
  ));
  const withShell = useBackgroundShellsStore((state) => (
    joinMatching(sessionIds, (id) => hasSelfOrDescendant(id, state.sessionIds))
  ));
  const withTasks = useSessionBackgroundTasksStore((state) => (
    joinMatching(sessionIds, (id) => hasSelfOrDescendant(id, state.tasksBySession))
  ));
  const withImage = useBackgroundImagesStore((state) => (
    joinMatching(sessionIds, (id) => hasSelfOrDescendant(id, state.sessionIds))
  ));
  const withPullRequest = usePrWatchStore((state) => (
    joinMatching(sessionIds, (id) => hasSelfOrDescendant(id, state.bySession))
  ));
  const withExtension = useExtensionWaitsStore((state) => (
    joinMatching(sessionIds, (id) => hasSelfOrDescendant(id, state.bySession))
  ));
  return useMemo(() => {
    if (!withSubagent && !withWorkflow && !withShell && !withTasks && !withImage && !withPullRequest && !withExtension) {
      return EMPTY_BACKGROUND_WORK_IDS;
    }
    const ids = new Set<string>();
    for (const joined of [withSubagent, withWorkflow, withShell, withTasks, withImage, withPullRequest, withExtension]) {
      if (!joined) continue;
      for (const id of joined.split('\n')) ids.add(id);
    }
    return ids;
  }, [withExtension, withImage, withPullRequest, withShell, withSubagent, withTasks, withWorkflow]);
};

/**
 * Every session `useSessionTurnActivity` reads as working, for a consumer that
 * asks about many at once: the running ones, their ancestors, and the sessions
 * waiting on work outside them (a workflow run, a command, a pull request).
 */
export const collectOpenTurnSessionIds = (
  activeSessionIds: ReadonlySet<string>,
  waitingSessionIds: readonly Iterable<string>[],
  resolveParentId: SessionParentResolver = resolveSessionParentId,
): ReadonlySet<string> => {
  const open = new Set(activeSessionIds);
  const addAncestors = (sessionId: string): void => {
    forEachAncestorId(sessionId, (ancestorId) => open.add(ancestorId), resolveParentId);
  };
  for (const activeId of activeSessionIds) addAncestors(activeId);
  for (const sessionIds of waitingSessionIds) {
    for (const sessionId of sessionIds) {
      open.add(sessionId);
      addAncestors(sessionId);
    }
  }
  return open;
};

// The last thing an idle session waited on ending closes its turn, the way the
// last subagent finishing does below. A wake reaches the session before its
// watch ends, so the session then runs on inside the same turn.
const settleSessionsWithoutBackgroundWork = (sessionIds: Iterable<string>, stillWaiting: (sessionId: string) => boolean): void => {
  const { activeSessionIds } = useGlobalSessionStatusStore.getState();
  const candidates = new Set<string>();
  for (const sessionId of sessionIds) {
    if (stillWaiting(sessionId)) continue;
    candidates.add(sessionId);
    forEachAncestorId(sessionId, (ancestorId) => candidates.add(ancestorId));
  }
  const timingMutations: SessionActivityTimingMutation[] = [];
  for (const sessionId of candidates) {
    if (turnStaysOpen(sessionId, activeSessionIds)) continue;
    timingMutations.push({ type: 'observe', sessionId, phase: 'settled' });
  }
  applySessionActivityTimingMutations(timingMutations);
};

useWorkflowActivityStore.subscribe((state, previous) => {
  if (state.runningSessionIds === previous.runningSessionIds) return;
  settleSessionsWithoutBackgroundWork(previous.runningSessionIds, (sessionId) => state.runningSessionIds.has(sessionId));
});

useBackgroundShellsStore.subscribe((state, previous) => {
  if (state.sessionIds === previous.sessionIds) return;
  settleSessionsWithoutBackgroundWork(previous.sessionIds, (sessionId) => state.sessionIds.has(sessionId));
});

useBackgroundImagesStore.subscribe((state, previous) => {
  if (state.sessionIds === previous.sessionIds) return;
  settleSessionsWithoutBackgroundWork(previous.sessionIds, (sessionId) => state.sessionIds.has(sessionId));
});

usePrWatchStore.subscribe((state, previous) => {
  if (state.bySession === previous.bySession) return;
  settleSessionsWithoutBackgroundWork(previous.bySession.keys(), (sessionId) => state.bySession.has(sessionId));
});

useExtensionWaitsStore.subscribe((state, previous) => {
  if (state.bySession === previous.bySession) return;
  settleSessionsWithoutBackgroundWork(previous.bySession.keys(), (sessionId) => state.bySession.has(sessionId));
});

// The end of a session's background tasks settles the timer they held open,
// unless the session runs again or a subagent still holds it. A turn the CLI
// starts afterwards gets a timer of its own, as after a subagent.
useSessionBackgroundTasksStore.subscribe((state, previous) => {
  if (state.tasksBySession === previous.tasksBySession) return;
  settleSessionsWithoutBackgroundWork(previous.tasksBySession.keys(), (sessionId) => state.tasksBySession.has(sessionId));
});

const normalizeStatusType = (type: string | undefined): ResolvedStatusType => {
  if (type === 'busy') return 'busy';
  if (type === 'retry') return 'retry';
  return 'idle';
};

const statusesEqual = (left: SessionStatus, right: SessionStatus): boolean => (
  left.type === right.type && JSON.stringify(left) === JSON.stringify(right)
);

// Both write paths normalize the directory key, so a polled snapshot can
// authoritatively replace entries written by events (and vice versa) even when
// the two sources format the same path differently (trailing slash, …).
const normalizeDirectory = (directory: string): string => (
  normalizeProjectPath(directory) ?? directory
);

const deriveActiveSessionIds = (
  statusById: ReadonlyMap<string, GlobalSessionStatusEntry>,
  current: ReadonlySet<string>,
): ReadonlySet<string> => {
  const next = new Set(statusById.keys());
  return next.size === current.size && [...next].every((sessionId) => current.has(sessionId))
    ? current
    : next;
};

export const resetGlobalSessionStatuses = (): void => {
  useGlobalSessionStatusStore.setState((state) => {
    const revision = state.revision + 1;
    return {
      observedById: new Map(),
      statusById: new Map(),
      activeSessionIds: EMPTY_ACTIVE_SESSION_IDS,
      resolvedStatusById: new Map(),
      statusSnapshotAtByDirectory: new Map(),
      revision,
      revisionById: new Map(),
      revisionFloor: revision,
    };
  });
};

/**
 * Replaces the status map wholesale and derives active membership from it.
 * This is the ONE sanctioned way to swap statusById from outside the event
 * reducers (runtime switch, tests) — previously a setState monkeypatch
 * derived membership for arbitrary callers, which silently trusted any
 * caller passing both fields to keep them consistent.
 */
export const replaceGlobalSessionStatusById = (statusById: Map<string, GlobalSessionStatusEntry>): void => {
  useGlobalSessionStatusStore.setState((state) => {
    const revision = state.revision + 1;
    const resolvedStatusById = new Map<string, ResolvedStatusType>();
    const revisionById = new Map<string, number>();
    for (const [sessionId, entry] of statusById) {
      resolvedStatusById.set(sessionId, normalizeStatusType(entry.status.type));
      revisionById.set(sessionId, revision);
    }
    return {
      observedById: new Map(),
      statusById,
      activeSessionIds: deriveActiveSessionIds(statusById, state.activeSessionIds),
      resolvedStatusById,
      statusSnapshotAtByDirectory: new Map(),
      revision,
      revisionById,
      revisionFloor: revision,
    };
  });
};

export const getGlobalSessionStatusRevision = (): number => (
  useGlobalSessionStatusStore.getState().revision
);

export const isGlobalSessionStatusOptimisticallyProtected = (sessionId: string): boolean => (
  (useGlobalSessionStatusStore.getState().statusById.get(sessionId)?.optimisticUntil ?? 0) > Date.now()
);

export const hasGlobalSessionStatusChangedSince = (sessionId: string, baselineRevision: number): boolean => {
  const state = useGlobalSessionStatusStore.getState();
  return (state.revisionById.get(sessionId) ?? state.revisionFloor) > baselineRevision;
};

export const resolveSessionStatusType = (
  globalStatus: ResolvedStatusType | undefined,
  childStatus: ResolvedStatusType | undefined,
): ResolvedStatusType => globalStatus ?? childStatus ?? 'idle';

export const getDirectoryOwnedSessionIds = (directory: string, sessions: readonly Session[]): string[] => {
  const scope = normalizeProjectPath(directory);
  if (!scope) return [];
  const ids: string[] = [];
  for (const session of sessions) {
    if (normalizeProjectPath(session.directory) === scope) ids.push(session.id);
  }
  return ids;
};

const trimStatusHistory = (
  revisionById: Map<string, number>,
  activeStatusById: Map<string, GlobalSessionStatusEntry>,
  initialResolvedStatusById: Map<string, ResolvedStatusType>,
  initialRevisionFloor: number,
): {
  resolvedStatusById: Map<string, ResolvedStatusType>;
  revisionFloor: number;
} => {
  let revisionFloor = initialRevisionFloor;
  let resolvedStatusById = initialResolvedStatusById;
  let terminalEntryCount = revisionById.size - activeStatusById.size;
  if (terminalEntryCount <= MAX_STATUS_HISTORY_ENTRIES) {
    return { resolvedStatusById, revisionFloor };
  }

  for (const [sessionId, revision] of revisionById) {
    if (terminalEntryCount <= MAX_STATUS_HISTORY_ENTRIES) break;
    if (activeStatusById.has(sessionId)) continue;
    revisionById.delete(sessionId);
    terminalEntryCount -= 1;
    revisionFloor = Math.max(revisionFloor, revision);
    if (resolvedStatusById.has(sessionId)) {
      if (resolvedStatusById === initialResolvedStatusById) {
        resolvedStatusById = new Map(resolvedStatusById);
      }
      resolvedStatusById.delete(sessionId);
    }
  }

  return { resolvedStatusById, revisionFloor };
};

const setStatus = (
  sessionId: string,
  directory: string,
  status: SessionStatus | { type: 'idle' },
  options?: { optimistic?: boolean },
): void => {
  useGlobalSessionStatusStore.setState((state) => {
    const type = normalizeStatusType(status.type);
    const revision = state.revision + 1;
    const revisionById = new Map(state.revisionById);
    revisionById.delete(sessionId);
    revisionById.set(sessionId, revision);

    let resolvedStatusById = state.resolvedStatusById;
    if (resolvedStatusById.get(sessionId) !== type) {
      resolvedStatusById = new Map(resolvedStatusById);
      resolvedStatusById.set(sessionId, type);
    }

    let statusById = state.statusById;
    const current = state.statusById.get(sessionId);
    if (type === 'idle') {
      if (current) {
        statusById = new Map(statusById);
        statusById.delete(sessionId);
      }
    } else {
      const normalizedStatus = status;
      const optimisticUntil = options?.optimistic
        ? Date.now() + OPTIMISTIC_STATUS_GRACE_MS
        : undefined;
      if (
        !current
        || current.directory !== directory
        || !statusesEqual(current.status, normalizedStatus)
        || current.optimisticUntil !== optimisticUntil
      ) {
        statusById = new Map(statusById);
        statusById.set(sessionId, { status: normalizedStatus, directory, optimisticUntil });
      }
    }

    let revisionFloor = state.revisionFloor;
    if (revisionById.size > MAX_STATUS_HISTORY_ENTRIES) {
      const trimmed = trimStatusHistory(revisionById, statusById, resolvedStatusById, revisionFloor);
      resolvedStatusById = trimmed.resolvedStatusById;
      revisionFloor = trimmed.revisionFloor;
    }

    return {
      statusById,
      activeSessionIds: statusById === state.statusById
        ? state.activeSessionIds
        : deriveActiveSessionIds(statusById, state.activeSessionIds),
      resolvedStatusById,
      revision,
      revisionById,
      revisionFloor,
    };
  });
};

const statusWriteWatchers = new Set<Set<string>>();

const noteStatusWrite = (sessionId: string): void => {
  for (const touched of statusWriteWatchers) touched.add(sessionId);
};

export const watchGlobalSessionStatusWrites = () => {
  const touched = new Set<string>();
  statusWriteWatchers.add(touched);
  return { touched, stop: () => { statusWriteWatchers.delete(touched); } };
};

type ActiveListReconcileDependencies = {
  skip: (sessionId: string) => boolean;
  covers: (directory: string) => boolean;
  resolveDirectory: (sessionId: string) => string | null;
};

export const buildActiveListReconcileEvents = (
  activeSessionIds: ReadonlySet<string>,
  deps: ActiveListReconcileDependencies,
): Map<string, SyncEvent[]> => {
  const { statusById } = useGlobalSessionStatusStore.getState();
  const eventsByDirectory = new Map<string, SyncEvent[]>();
  const push = (directory: string, sessionID: string, type: 'idle' | 'busy') => {
    const events = eventsByDirectory.get(directory) ?? [];
    events.push({ type: 'session.status', properties: { sessionID, status: { type } } });
    eventsByDirectory.set(directory, events);
  };
  for (const [sessionId, entry] of statusById) {
    if (activeSessionIds.has(sessionId) || deps.skip(sessionId) || !deps.covers(entry.directory)) continue;
    push(entry.directory, sessionId, 'idle');
  }
  for (const sessionId of activeSessionIds) {
    if (statusById.has(sessionId) || deps.skip(sessionId)) continue;
    const directory = deps.resolveDirectory(sessionId);
    if (!directory || !deps.covers(directory)) continue;
    push(directory, sessionId, 'busy');
  }
  return eventsByDirectory;
};

export const setGlobalSessionStatus = (
  sessionId: string,
  directory: string | null | undefined,
  status: 'busy' | 'idle',
  options?: { optimistic?: boolean },
): void => {
  if (!sessionId) return;
  if (statusWriteWatchers.size > 0) noteStatusWrite(sessionId);
  setStatus(
    sessionId,
    normalizeDirectory(directory ?? ''),
    { type: status },
    options,
  );
};

// Event-driven path: called by the sync dispatcher for status-bearing events
// whose directory has no child store. Mirrors the child reducer's semantics
// (`session.idle` / `session.error` both resolve to idle).
export const applyGlobalSessionStatusEvents = (directory: string, payloads: readonly SyncEvent[]): void => {
  if (payloads.length === 0) return;
  if (statusWriteWatchers.size > 0) {
    for (const payload of payloads) {
      if (payload.type === 'session.status' || payload.type === 'session.idle' || payload.type === 'session.error' || payload.type === 'session.deleted') {
        if (payload.properties.sessionID) noteStatusWrite(payload.properties.sessionID);
      }
    }
  }
  const normalizedDirectory = normalizeDirectory(directory);
  const orderingMutations: SessionOrderingMutation[] = [];
  const timingMutations: SessionActivityTimingMutation[] = [];

  useGlobalSessionStatusStore.setState((state) => {
    let statusById = state.statusById;
    let activeSessionIds = state.activeSessionIds;
    let mutableActiveIds: Set<string> | null = null;
    const draftActiveIds = (): Set<string> => {
      mutableActiveIds ??= new Set(activeSessionIds);
      activeSessionIds = mutableActiveIds;
      return mutableActiveIds;
    };
    let resolvedStatusById = state.resolvedStatusById;
    let observedById: Map<string, ObservedOutcome> | null = null;
    const touchedIds = new Set<string>();
    const readObserved = (): ReadonlyMap<string, ObservedOutcome> => observedById ?? state.observedById;
    const draftObserved = (): Map<string, ObservedOutcome> => (observedById ??= new Map(state.observedById));

    const observe = (id: string, outcome: 'completed' | 'failed' | null): void => {
      const previous = readObserved().get(id);
      // OpenCode may publish idle after an error for the same failed turn.
      const nextOutcome = outcome === 'completed' && previous?.outcome === 'failed' ? 'failed' : outcome;
      if (previous?.directory === normalizedDirectory && previous.outcome === nextOutcome) return;
      const draft = draftObserved();
      draft.delete(id);
      draft.set(id, { directory: normalizedDirectory, outcome: nextOutcome });
      if (draft.size > MAX_OBSERVED_ENTRIES) {
        const oldest = draft.keys().next().value;
        if (oldest) draft.delete(oldest);
      }
    };
    const forgetObservation = (sessionId: string): void => {
      if (!readObserved().has(sessionId)) return;
      draftObserved().delete(sessionId);
    };
    const removeActiveStatus = (sessionId: string): void => {
      if (statusById.has(sessionId)) {
        if (statusById === state.statusById) statusById = new Map(statusById);
        statusById.delete(sessionId);
      }
      if (activeSessionIds.has(sessionId)) {
        draftActiveIds().delete(sessionId);
      }
    };
    const setResolvedStatus = (sessionId: string, type: ResolvedStatusType): void => {
      if (resolvedStatusById.get(sessionId) === type) return;
      if (resolvedStatusById === state.resolvedStatusById) resolvedStatusById = new Map(resolvedStatusById);
      resolvedStatusById.set(sessionId, type);
    };
    const notifyTransition = (sessionId: string): void => {
      for (const listener of transitionListeners) listener(sessionId, activeSessionIds);
    };
    const settledIds: string[] = [];
    const settle = (sessionId: string): void => {
      touchedIds.add(sessionId);
      removeActiveStatus(sessionId);
      setResolvedStatus(sessionId, 'idle');
      notifyTransition(sessionId);
      orderingMutations.push({ type: 'observe', sessionId, phase: 'settled' });
      settledIds.push(sessionId);
      if (!hasBackgroundWork(sessionId, activeSessionIds)) {
        timingMutations.push({ type: 'observe', sessionId, phase: 'settled' });
      } else {
        timingMutations.push({ type: 'hold', sessionId });
      }
    };
    const remove = (sessionId: string): void => {
      touchedIds.add(sessionId);
      removeActiveStatus(sessionId);
      forgetObservation(sessionId);
      if (resolvedStatusById.has(sessionId)) {
        if (resolvedStatusById === state.resolvedStatusById) resolvedStatusById = new Map(resolvedStatusById);
        resolvedStatusById.delete(sessionId);
      }
      orderingMutations.push({ type: 'remove', sessionId });
      timingMutations.push({ type: 'remove', sessionId });
    };

    for (const payload of payloads) {
      if (payload.type === 'session.status') {
        const props = payload.properties;
        if (!props.sessionID) continue;
        const type = normalizeStatusType(props.status?.type);
        observe(props.sessionID, type === 'idle' ? readObserved().get(props.sessionID)?.outcome ?? null : null);
        if (type === 'idle') {
          settle(props.sessionID);
          continue;
        }
        touchedIds.add(props.sessionID);
        setResolvedStatus(props.sessionID, type);
        const status = props.status;
        const current = statusById.get(props.sessionID);
        if (
          !current
          || current.directory !== normalizedDirectory
          || !statusesEqual(current.status, status)
          || current.optimisticUntil !== undefined
        ) {
          if (statusById === state.statusById) statusById = new Map(statusById);
          statusById.set(props.sessionID, { status, directory: normalizedDirectory });
        }
        if (!activeSessionIds.has(props.sessionID)) {
          draftActiveIds().add(props.sessionID);
        }
        notifyTransition(props.sessionID);
        orderingMutations.push({ type: 'observe', sessionId: props.sessionID, phase: 'active' });
        timingMutations.push({ type: 'observe', sessionId: props.sessionID, phase: 'active', turnStart: props.turnStart });
        continue;
      }

      if (payload.type === 'session.idle' || payload.type === 'session.error') {
        const props = payload.properties;
        if (props.sessionID) {
          observe(props.sessionID, payload.type === 'session.error' ? 'failed' : 'completed');
          settle(props.sessionID);
          if (payload.type === 'session.error') {
            for (const id of collectSessionAndAncestorIds(props.sessionID)) {
              orderingMutations.push({ type: 'promote', sessionId: id });
            }
          }
        }
        continue;
      }

      if (payload.type === 'session.patched') {
        if (payload.properties.patch.time?.archived) remove(payload.properties.sessionID);
        continue;
      }

      if (payload.type === 'session.deleted') remove(payload.properties.sessionID);

    }

    for (const settledId of settledIds) {
      forEachAncestorId(settledId, (ancestorId) => {
        if (activeSessionIds.has(ancestorId) || hasBackgroundWork(ancestorId, activeSessionIds)) return;
        timingMutations.push({ type: 'observe', sessionId: ancestorId, phase: 'settled' });
      });
    }
    if (touchedIds.size === 0 && observedById === null) return state;
    const revision = state.revision + 1;
    const revisionById = new Map(state.revisionById);
    for (const sessionId of touchedIds) {
      revisionById.delete(sessionId);
      revisionById.set(sessionId, revision);
    }
    let revisionFloor = state.revisionFloor;
    if (revisionById.size > MAX_STATUS_HISTORY_ENTRIES) {
      const trimmed = trimStatusHistory(revisionById, statusById, resolvedStatusById, revisionFloor);
      resolvedStatusById = trimmed.resolvedStatusById;
      revisionFloor = trimmed.revisionFloor;
    }
    return {
      observedById: observedById ?? state.observedById,
      statusById,
      activeSessionIds,
      resolvedStatusById,
      revision,
      revisionById,
      revisionFloor,
    };
  });

  applySessionOrderingMutations(orderingMutations);
  applySessionActivityTimingMutations(timingMutations);
};

export const applyGlobalSessionStatusEvent = (directory: string, payload: SyncEvent): void => {
  applyGlobalSessionStatusEvents(directory, [payload]);
};

// Polled path: an authoritative `/session/status?directory=X` snapshot. Entries
// missing from the snapshot are idle now — cleared both by directory key and by
// the caller's session-id list (the server may report a canonicalized directory
// that differs from the key an event wrote, e.g. via symlinks). Seeds the
// initial state (events only deliver changes) and reconciles missed events.
// `baselineRevision` rejects entries changed after the request started, and
// 'monotonic' mode never lowers an active status (periodic poll), while
// 'authoritative' mode treats omissions as idle (reconnect / escalated resync).
// `covers` names the sessions the snapshot decides; the others keep their
// entries because their source could not be read (native CLI sessions whose
// status read failed next to a successful OpenCode snapshot).
export const applyGlobalSessionStatusSnapshot = (
  rawDirectory: string,
  raw: Record<string, SessionStatus>,
  knownSessionIds?: Iterable<string>,
  baselineRevision = Number.POSITIVE_INFINITY,
  mode: 'monotonic' | 'authoritative' = 'authoritative',
  covers: (sessionId: string) => boolean = () => true,
): void => {
  const directory = normalizeDirectory(rawDirectory);
  const known = new Set(knownSessionIds ?? []);
  if (statusWriteWatchers.size > 0) {
    for (const sessionId of known) noteStatusWrite(sessionId);
    for (const sessionId of Object.keys(raw)) noteStatusWrite(sessionId);
    for (const [sessionId, entry] of useGlobalSessionStatusStore.getState().statusById) {
      if (entry.directory === directory) noteStatusWrite(sessionId);
    }
  }
  const orderingActive = new Set<string>();
  const orderingKnown = new Set<string>();

  useGlobalSessionStatusStore.setState((state) => {
    let statusChanged = false;
    let observedById: Map<string, ObservedOutcome> | null = null;
    const draftObserved = (): Map<string, ObservedOutcome> => (observedById ??= new Map(state.observedById));
    const next = new Map(state.statusById);
    const touchedIds = new Set<string>();
    let resolvedStatusById = state.resolvedStatusById;
    let activeSessionIds = state.activeSessionIds;
    let mutableActiveIds: Set<string> | null = null;
    const draftActiveIds = (): Set<string> => {
      mutableActiveIds ??= new Set(activeSessionIds);
      activeSessionIds = mutableActiveIds;
      return mutableActiveIds;
    };
    const now = Date.now();
    const statusSnapshotAtByDirectory = mode === 'authoritative'
      ? new Map(state.statusSnapshotAtByDirectory).set(directory, now)
      : state.statusSnapshotAtByDirectory;

    const setResolvedStatus = (sessionId: string, status: ResolvedStatusType): void => {
      if (resolvedStatusById.get(sessionId) === status) return;
      if (resolvedStatusById === state.resolvedStatusById) resolvedStatusById = new Map(resolvedStatusById);
      resolvedStatusById.set(sessionId, status);
    };
    const canApply = (sessionId: string): boolean => (
      covers(sessionId) && (state.revisionById.get(sessionId) ?? state.revisionFloor) <= baselineRevision
    );
    const isOptimisticallyProtected = (sessionId: string): boolean => (
      (next.get(sessionId)?.optimisticUntil ?? 0) > now
    );
    const removeActiveSession = (sessionId: string): void => {
      if (!activeSessionIds.has(sessionId)) return;
      draftActiveIds().delete(sessionId);
    };
    const addActiveSession = (sessionId: string): void => {
      if (activeSessionIds.has(sessionId)) return;
      draftActiveIds().add(sessionId);
    };
    const markOrdering = (sessionId: string, type: ResolvedStatusType): void => {
      orderingKnown.add(sessionId);
      if (type !== 'idle') orderingActive.add(sessionId);
    };

    if (mode === 'authoritative') {
      for (const [sessionId, entry] of state.statusById) {
        if (
          (entry.directory === directory || known.has(sessionId))
          && !(sessionId in raw)
          && canApply(sessionId)
          && !isOptimisticallyProtected(sessionId)
        ) {
          next.delete(sessionId);
          removeActiveSession(sessionId);
          statusChanged = true;
          touchedIds.add(sessionId);
          setResolvedStatus(sessionId, 'idle');
          markOrdering(sessionId, 'idle');
        }
      }
    }

    for (const [sessionId, status] of Object.entries(raw)) {
      if (!canApply(sessionId)) continue;
      const type = normalizeStatusType(status?.type);
      if (mode === 'monotonic' && type === 'idle') continue;
      if (type === 'idle' && isOptimisticallyProtected(sessionId)) continue;
      const observed = (observedById ?? state.observedById).get(sessionId);
      if (type !== 'idle' && observed?.outcome) {
        draftObserved().set(sessionId, { directory, outcome: null });
      }
      touchedIds.add(sessionId);
      setResolvedStatus(sessionId, type);
      markOrdering(sessionId, type);
      const current = next.get(sessionId);
      if (type === 'idle') {
        if (current && (current.directory === directory || known.has(sessionId))) {
          next.delete(sessionId);
          removeActiveSession(sessionId);
          statusChanged = true;
        }
        continue;
      }

      const normalizedStatus = status;
      if (
        !current
        || current.directory !== directory
        || !statusesEqual(current.status, normalizedStatus)
        || current.optimisticUntil !== undefined
      ) {
        next.set(sessionId, { status: normalizedStatus, directory });
        statusChanged = true;
      }
      addActiveSession(sessionId);
    }

    if (mode === 'authoritative') {
      for (const sessionId of known) {
        if (!canApply(sessionId) || isOptimisticallyProtected(sessionId)) continue;
        touchedIds.add(sessionId);
        const type = normalizeStatusType(raw[sessionId]?.type);
        if (!(sessionId in raw)) setResolvedStatus(sessionId, 'idle');
        markOrdering(sessionId, type);
      }
    }
    if (touchedIds.size === 0) {
      const observedChanged = observedById !== null;
      const snapshotAtChanged = statusSnapshotAtByDirectory !== state.statusSnapshotAtByDirectory;
      if (!observedChanged && !snapshotAtChanged) return state;
      return {
        ...(observedChanged ? { observedById: observedById ?? state.observedById } : {}),
        ...(snapshotAtChanged ? { statusSnapshotAtByDirectory } : {}),
      };
    }

    const revision = state.revision + 1;
    const revisionById = new Map(state.revisionById);
    for (const sessionId of touchedIds) {
      revisionById.delete(sessionId);
      revisionById.set(sessionId, revision);
    }
    const statusById = statusChanged ? next : state.statusById;
    let revisionFloor = state.revisionFloor;
    if (revisionById.size > MAX_STATUS_HISTORY_ENTRIES) {
      const trimmed = trimStatusHistory(revisionById, statusById, resolvedStatusById, revisionFloor);
      resolvedStatusById = trimmed.resolvedStatusById;
      revisionFloor = trimmed.revisionFloor;
    }
    return {
      observedById: observedById ?? state.observedById,
      statusById,
      activeSessionIds,
      resolvedStatusById,
      statusSnapshotAtByDirectory,
      revision,
      revisionById,
      revisionFloor,
    };
  });

  const orderingScope = mode === 'authoritative' ? orderingKnown : orderingActive;
  reconcileSessionActivitySnapshot(orderingActive, orderingScope);
  reconcileSessionActivityTiming(
    withBackgroundWork(useGlobalSessionStatusStore.getState().activeSessionIds),
    (sessionId) => mode === 'authoritative' && orderingKnown.has(sessionId),
  );
};

export {
  useGlobalSessionStatusStore,
  setSessionParentResolver,
  hasActiveSubagent,
} from './session-turn-activity';
