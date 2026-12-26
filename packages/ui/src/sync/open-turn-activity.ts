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
  waitingOnImage: boolean | 'video' = false,
  waitingOnExtension = false,
  waitingOnTasks = false,
): SessionTurnActivity | null => {
  if (status === 'running') return status;
  if (workflowRunning) return 'workflow';
  if (status) return status;
  if (waitingOnShell) return 'shell';
  if (waitingOnTasks) return 'tasks';
  if (waitingOnImage) return waitingOnImage === 'video' ? 'video' : 'image';
  if (waitingOnPullRequest) return 'pullRequest';
  return waitingOnExtension ? 'extensionWait' : null;
};
type SessionStatusActivity = 'running' | 'subagent' | null;
type SessionStatusSnapshot = '' | `running:${string}` | `subagent:${string}`;
type SessionTurnActivityDetails = {
  activity: SessionTurnActivity | null;
  sourceSessionId: string | null;
};

const relatedStatusSnapshot = (
  sessionId: string,
  relatedSessionId: string | null,
  activeSessionIds: ReadonlySet<string>,
): SessionStatusSnapshot => {
  if (activeSessionIds.has(sessionId)) return `running:${sessionId}`;
  if (relatedSessionId && activeSessionIds.has(relatedSessionId)) return `running:${relatedSessionId}`;
  if (hasActiveSubagent(sessionId, activeSessionIds)) return 'subagent:';
  if (relatedSessionId && hasActiveSubagent(relatedSessionId, activeSessionIds)) {
    return `subagent:${relatedSessionId}`;
  }
  return '';
};

const WAITING_OWN_SOURCE = '\0own';

const relatedWaitingSource = (
  sessionId: string,
  relatedSessionId: string | null,
  candidates: ReadonlySet<string> | ReadonlyMap<string, unknown>,
): string => {
  if (hasSelfOrDescendant(sessionId, candidates)) return WAITING_OWN_SOURCE;
  if (relatedSessionId && hasSelfOrDescendant(relatedSessionId, candidates)) return relatedSessionId;
  return '';
};

const waitingSourceSessionId = (source: string): string | null => (
  source && source !== WAITING_OWN_SOURCE ? source : null
);

export const useSessionTurnActivityDetails = (
  sessionId: string,
  relatedSessionId?: string | null,
): SessionTurnActivityDetails => {
  const relatedId = relatedSessionId && relatedSessionId !== sessionId ? relatedSessionId : null;
  const statusSnapshot = useGlobalSessionStatusStore((state) => relatedStatusSnapshot(sessionId, relatedId, state.activeSessionIds));
  const status: SessionStatusActivity = statusSnapshot.startsWith('running:')
    ? 'running'
    : statusSnapshot.startsWith('subagent:')
      ? 'subagent'
      : null;
  const statusSourceId = status ? statusSnapshot.slice(status.length + 1) : '';
  const workflowSource = useWorkflowActivityStore((state) => (
    status === 'running' ? '' : relatedWaitingSource(sessionId, relatedId, state.runningSessionIds)
  ));
  const workflowRunning = workflowSource !== '';
  const skipLower = status !== null || workflowRunning;
  const shellSource = useBackgroundShellsStore((state) => (
    skipLower ? '' : relatedWaitingSource(sessionId, relatedId, state.sessionIds)
  ));
  const waitingOnShell = shellSource !== '';
  const taskSource = useSessionBackgroundTasksStore((state) => (
    skipLower || waitingOnShell ? '' : relatedWaitingSource(sessionId, relatedId, state.tasksBySession)
  ));
  const mediaSource = useBackgroundImagesStore((state) => (
    skipLower || waitingOnShell ? '' : relatedWaitingSource(sessionId, relatedId, state.sessionIds)
  ));
  const waitingOnMedia = mediaSource !== '';
  const waitingOnVideo = useBackgroundImagesStore((state) => (
    waitingOnMedia && hasSelfOrDescendant(waitingSourceSessionId(mediaSource) ?? sessionId, state.videoSessionIds)
  ));
  const pullRequestSource = usePrWatchStore((state) => (
    skipLower || waitingOnShell || waitingOnMedia
      ? ''
      : relatedWaitingSource(sessionId, relatedId, state.bySession)
  ));
  const waitingOnPullRequest = pullRequestSource !== '';
  const extensionSource = useExtensionWaitsStore((state) => (
    skipLower || waitingOnShell || waitingOnMedia || waitingOnPullRequest
      ? ''
      : relatedWaitingSource(sessionId, relatedId, state.bySession)
  ));
  const waitingOnExtension = extensionSource !== '';
  const activity = resolveSessionTurnActivity(
    status,
    workflowRunning,
    waitingOnShell,
    waitingOnPullRequest,
    waitingOnVideo ? 'video' : waitingOnMedia,
    waitingOnExtension, taskSource !== '',
  );
  const waitingSource = activity === 'tasks' ? taskSource : activity === 'workflow'
    ? workflowSource
    : activity === 'shell'
      ? shellSource
      : activity === 'image' || activity === 'video'
        ? mediaSource
        : activity === 'pullRequest'
          ? pullRequestSource
          : activity === 'extensionWait'
            ? extensionSource
            : '';
  const sourceSessionId = activity === 'running' || activity === 'subagent'
    ? statusSourceId || null
    : waitingSourceSessionId(waitingSource);
  return {
    activity,
    sourceSessionId,
  };
};

export const useSessionTurnActivity = (sessionId: string, relatedSessionId?: string | null): SessionTurnActivity | null => (
  useSessionTurnActivityDetails(sessionId, relatedSessionId).activity
);

type LinkedSessionIds = ReadonlyMap<string, readonly string[]>;

const NO_SESSION_IDS: readonly string[] = [];

const useStandInForks = (linkedSessionIds: LinkedSessionIds | undefined): LinkedSessionIds | undefined => {
  const ownerIds = useMemo(() => (linkedSessionIds ? [...linkedSessionIds.keys()] : NO_SESSION_IDS), [linkedSessionIds]);
  const inWorkflow = useWorkflowActivityStore((state) => (
    joinMatching(ownerIds, (id) => hasSelfOrDescendant(id, state.runningSessionIds))
  ));
  const onShell = useBackgroundShellsStore((state) => (
    joinMatching(ownerIds, (id) => hasSelfOrDescendant(id, state.sessionIds))
  ));
  const onImage = useBackgroundImagesStore((state) => (
    joinMatching(ownerIds, (id) => hasSelfOrDescendant(id, state.sessionIds))
  ));
  return useMemo(() => {
    if (!linkedSessionIds || (!inWorkflow && !onShell && !onImage)) return linkedSessionIds;
    const held = new Set([inWorkflow, onShell, onImage].flatMap((joined) => joined.split('\n')));
    return new Map([...linkedSessionIds].filter(([ownerId]) => !held.has(ownerId)));
  }, [inWorkflow, linkedSessionIds, onImage, onShell]);
};

const findOpenTurn = (
  sessionIds: readonly string[],
  linkedSessionIds: LinkedSessionIds | undefined,
  candidates: ReadonlySet<string> | ReadonlyMap<string, unknown>,
): string | null => {
  for (const sessionId of sessionIds) {
    if (hasSelfOrDescendant(sessionId, candidates)) return sessionId;
    const forkId = linkedSessionIds?.get(sessionId)?.find((id) => hasSelfOrDescendant(id, candidates));
    if (forkId) return forkId;
  }
  return null;
};

export const useFirstSessionWithOpenTurn = (
  sessionIds: readonly string[],
  linkedSessionIds?: LinkedSessionIds,
): string | null => {
  const forks = useStandInForks(linkedSessionIds);
  const inTurn = useGlobalSessionStatusStore((state) => (
    findOpenTurn(sessionIds, forks, state.activeSessionIds)
  ));
  const inWorkflow = useWorkflowActivityStore((state) => (
    inTurn ? null : findOpenTurn(sessionIds, forks, state.runningSessionIds)
  ));
  const onShell = useBackgroundShellsStore((state) => (
    inTurn || inWorkflow ? null : findOpenTurn(sessionIds, forks, state.sessionIds)
  ));
  const onTasks = useSessionBackgroundTasksStore((state) => (
    inTurn || inWorkflow || onShell ? null : findOpenTurn(sessionIds, forks, state.tasksBySession)
  ));
  const onImage = useBackgroundImagesStore((state) => (
    inTurn || inWorkflow || onShell ? null : findOpenTurn(sessionIds, forks, state.sessionIds)
  ));
  const onPullRequest = usePrWatchStore((state) => (
    inTurn || inWorkflow || onShell || onImage ? null : findOpenTurn(sessionIds, forks, state.bySession)
  ));
  const onExtension = useExtensionWaitsStore((state) => (
    inTurn || inWorkflow || onShell || onImage || onPullRequest
      ? null
      : findOpenTurn(sessionIds, forks, state.bySession)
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
