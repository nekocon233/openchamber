import { useMemo } from 'react';
import { useBackgroundShellsStore } from './background-shells';
import { useBackgroundImagesStore } from './background-images';
import { useSessionBackgroundTasksStore } from './session-background-tasks';
import { useWorkflowActivityStore } from './workflow-activity';
import { usePrWatchStore } from './pr-watch';
import { useExtensionWaitsStore } from './extension-waits';
import type { SessionParentResolver, SessionTurnActivity } from './session-turn-activity';
import { useGlobalSessionStatusStore, resolveSessionParentId, forEachAncestorId, hasActiveSubagent } from './session-turn-activity';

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

export const hasSelfOrDescendant = (
  sessionId: string,
  candidates: ReadonlySet<string> | ReadonlyMap<string, unknown>,
  resolveParentId: SessionParentResolver = resolveSessionParentId,
): boolean => (
  candidates.size > 0 && (candidates.has(sessionId) || hasDescendantIn(sessionId, candidates.keys(), resolveParentId))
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
